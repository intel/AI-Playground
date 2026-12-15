import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import type { ComfyUiPreset } from '@/lib/presetSchemas'
import type { MediaAgentCatalog } from '@/types/chatIpc'
import {
  ENABLE_REQUEST_TOOL,
  SWITCHED_OFF_MEDIA_PRESET_NOTE as SWITCHED_OFF_NOTE,
} from '@/types/agentCapabilities'
import type { ArtifactRunResult } from '../../artifact/runner'
import type { MediaTurnSource } from '../../agent/capabilities/mediaTurnSource'

// An Enable Request for a switched-off Media Preset, asked by the Media Specialist's run when it
// reaches that preset: the `media` tool, the specialist runner and the in-process Comfy run are
// real; the model is scripted, the artifact run and the renderer's answer are stubbed.

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => os.tmpdir()) },
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../chat/chatModelMain', () => ({ createMainChatModel: vi.fn() }))

vi.mock('../../observability/laminar', () => ({
  noteLlamaCppChatTimings: vi.fn(),
  noteMainChatTurnContext: vi.fn(),
  markDelegatedMediaRun: vi.fn(),
}))

const submitArtifactRun = vi.fn<(payload: unknown) => Promise<ArtifactRunResult>>()
vi.mock('../../kernel/orchestrator', () => ({
  runMediaRequest: async <T>(fn: () => Promise<T>) => fn(),
  submitArtifactRun: (payload: unknown) => submitArtifactRun(payload),
  cancelArtifactRun: vi.fn(),
}))

vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

const executeToolInRenderer = vi.fn()
vi.mock('../../agent/piCustomTools.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../agent/piCustomTools.ts')>()
  return {
    ...actual,
    executeToolInRenderer: (...args: unknown[]) => executeToolInRenderer(...args),
    saveGeneratedMediaToWorkspace: async (result: unknown) => result,
  }
})

const { createMainChatModel } = await import('../../chat/chatModelMain')
const { setMediaCatalogProvider } = await import('../../artifact/inProcessComfy')
const { buildDelegatedMediaTool } = await import('../../agent/capabilities/mediaDelegation')
const { holdMediaSpecialist, releaseMediaSpecialist, mediaSpecialistOf } =
  await import('../../agent/capabilities/mediaSpecialistCatalog')
const { ownedMediaSource, turnMediaSource } =
  await import('../../agent/capabilities/mediaTurnSource')

const SESSION = 'aipg-agent-s1-Assistant'

function preset(name: string): ComfyUiPreset {
  return {
    type: 'comfy',
    backend: 'comfyui',
    name,
    category: 'create-images',
    toolCategory: 'create-images',
    settings: [],
    comfyUiApiWorkflow: {},
  } as unknown as ComfyUiPreset
}

const CATALOG: MediaAgentCatalog = {
  system: 'You are the media specialist.',
  toolSpecs: [
    {
      name: 'comfyUI',
      description: 'Create images',
      inputSchema: {
        type: 'object',
        properties: {
          workflow: { type: 'string', enum: ['Draft Image'] },
          prompt: { type: 'string' },
        },
      },
    },
  ],
  repairData: {
    comfyUI: { names: ['Draft Image'], defaultWorkflow: 'Draft Image', switchedOff: ['Fancy'] },
  },
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

function stream(...parts: Record<string, unknown>[]) {
  return {
    stream: simulateReadableStream({
      chunks: [{ type: 'stream-start', warnings: [] }, ...parts] as never[],
      chunkDelayInMs: 0,
    }),
  }
}

const callComfy = (workflow: string | null, id: string) =>
  stream(
    {
      type: 'tool-call',
      toolCallId: id,
      toolName: 'comfyUI',
      input: JSON.stringify(workflow ? { workflow, prompt: 'a castle' } : { prompt: 'a castle' }),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
  )

const reply = (text: string) =>
  stream(
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
  )

type Seen = { system: string; request: string; workflowEnum: unknown; toolResults: unknown[] }

/** A specialist that calls comfyUI with each of `workflows` in turn (null: none), then reports. */
function scriptedSpecialist(workflows: (string | null)[]): Seen[] {
  const seen: Seen[] = []
  let call = 0
  const model = new MockLanguageModelV3({
    doStream: async ({ prompt, tools }) => {
      const system = prompt.find((m) => m.role === 'system')?.content
      const comfy = (tools ?? []).find((t) => t.name === 'comfyUI') as
        { inputSchema: { properties: { workflow: { enum?: unknown } } } } | undefined
      seen.push({
        system: typeof system === 'string' ? system : '',
        request: prompt
          .filter((m) => m.role === 'user')
          .flatMap((m) => m.content)
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join('\n'),
        workflowEnum: comfy?.inputSchema.properties.workflow.enum,
        toolResults: prompt
          .filter((m) => m.role === 'tool')
          .flatMap((m) => m.content)
          .map((part) => ('output' in part ? part.output : undefined)),
      })
      const next = call
      call++
      return next < workflows.length ? callComfy(workflows[next], `c${call}`) : reply('Done.')
    },
  })
  vi.mocked(createMainChatModel).mockReturnValue(model)
  return seen
}

async function mediaTool(media: MediaTurnSource = turnMediaSource(SESSION)) {
  const spec = { name: 'media', description: 'media', inputSchema: { type: 'object' } }
  const tool = await buildDelegatedMediaTool(
    {
      sessionId: SESSION,
      workspaceDir: os.tmpdir(),
      toolSpecs: [spec],
      agentDir: os.tmpdir(),
      keepModelsLoaded: false,
      media,
    },
    spec,
  )
  return tool as unknown as {
    execute: (
      id: string,
      params: unknown,
      signal: AbortSignal,
    ) => Promise<{ details?: { failure?: unknown } }>
  }
}

type Submitted = { preset: { name: string } }

function presetsRun(): string[] {
  return submitArtifactRun.mock.calls.map(([payload]) => (payload as Submitted).preset.name)
}

const signal = new AbortController().signal

beforeEach(() => {
  vi.clearAllMocks()
  setMediaCatalogProvider(async () => ({
    comfy: new Map([preset('Draft Image'), preset('Fancy')].map((p) => [p.name, p])),
    chat: new Map(),
  }))
  submitArtifactRun.mockImplementation(async (payload) => ({
    state: 'completed',
    items: [
      {
        id: 'i1',
        type: 'image',
        state: 'done',
        mode: 'imageGen',
        imageUrl: 'aipg-media://castle.png',
        settings: { preset: (payload as Submitted).preset.name },
      },
    ],
  }))
  holdMediaSpecialist(SESSION, 'turn-1', {
    catalog: structuredClone(CATALOG),
    chatModel: { backend: 'llamaCPP', modelId: 'm', baseUrl: 'http://127.0.0.1:39101' },
    keepModelsLoaded: false,
  })
})

afterEach(() => releaseMediaSpecialist(SESSION))

describe('Enable Request for a named Media Preset', () => {
  it('never offers a switched-off Media Preset on a toolset that asks nothing', async () => {
    releaseMediaSpecialist(SESSION)
    const source = ownedMediaSource({
      sessionId: SESSION,
      workspaceDir: os.tmpdir(),
      modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
      mediaAgent: structuredClone(CATALOG),
    })
    const seen = scriptedSpecialist([])

    await (await mediaTool(source)).execute('m1', { request: 'a castle with Fancy' }, signal)

    expect(seen[0].workflowEnum).toEqual(['Draft Image'])
    expect(seen[0].system).not.toContain(SWITCHED_OFF_NOTE)
    expect(executeToolInRenderer).not.toHaveBeenCalled()
  })

  it('lists the switched-off Media Preset to the Media Specialist, marked as such', async () => {
    const seen = scriptedSpecialist([])
    await (await mediaTool()).execute('m1', { request: 'a castle' }, signal)

    expect(seen[0].system).toContain(`Fancy (${SWITCHED_OFF_NOTE})`)
    expect(seen[0].workflowEnum).toEqual(['Draft Image', 'Fancy'])
  })

  it('asks once naming the preset, and on yes makes the media with it in the same run', async () => {
    scriptedSpecialist(['Fancy'])
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await mediaTool()).execute('m1', { request: 'a castle with Fancy' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(executeToolInRenderer).toHaveBeenCalledWith(
      SESSION,
      ENABLE_REQUEST_TOOL,
      { kind: 'mediaPreset', name: 'Fancy' },
      'm1',
      expect.anything(),
    )
    expect(presetsRun()).toEqual(['Fancy'])
  })

  it("shows the Session's next media call the preset as switched on", async () => {
    scriptedSpecialist(['Fancy'])
    executeToolInRenderer.mockResolvedValue({ enabled: true })
    const tool = await mediaTool()
    await tool.execute('m1', { request: 'a castle with Fancy' }, signal)

    const seen = scriptedSpecialist(['Fancy'])
    await tool.execute('m2', { request: 'another one with Fancy' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(seen[0].system).not.toContain(SWITCHED_OFF_NOTE)
    expect(mediaSpecialistOf(SESSION)?.catalog.repairData?.comfyUI?.names).toContain('Fancy')
    expect(presetsRun()).toEqual(['Fancy', 'Fancy'])
  })

  it('on no returns the neutral declined result and does not ask again in that run', async () => {
    const seen = scriptedSpecialist(['Fancy', 'Fancy'])
    executeToolInRenderer.mockResolvedValue({ enabled: false })

    const result = await (await mediaTool()).execute('m1', { request: 'Fancy castle' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(submitArtifactRun).not.toHaveBeenCalled()
    expect(seen[2].toolResults).toHaveLength(2)
    for (const output of seen[2].toolResults) {
      expect(JSON.stringify(output)).toContain('"declined":true')
    }
    expect(result.details?.failure).toEqual({ state: 'cancelled' })
  })

  it("holds a no for the Turn's next media call, and asks again in the next Turn", async () => {
    executeToolInRenderer.mockResolvedValue({ enabled: false })
    const tool = await mediaTool()
    scriptedSpecialist(['Fancy'])
    await tool.execute('m1', { request: 'a castle with Fancy' }, signal)

    const seen = scriptedSpecialist(['Fancy'])
    await tool.execute('m2', { request: 'Fancy, please' }, signal)
    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(seen[1].toolResults)).toContain('"declined":true')

    releaseMediaSpecialist(SESSION, 'turn-1')
    holdMediaSpecialist(SESSION, 'turn-2', {
      catalog: structuredClone(CATALOG),
      chatModel: { backend: 'llamaCPP', modelId: 'm', baseUrl: 'http://127.0.0.1:39101' },
      keepModelsLoaded: false,
    })
    scriptedSpecialist(['Fancy'])
    await tool.execute('m3', { request: 'Fancy now?' }, signal)
    expect(executeToolInRenderer).toHaveBeenCalledTimes(2)
    expect(submitArtifactRun).not.toHaveBeenCalled()
  })

  it('counts an Enable Request the window could not answer as no', async () => {
    scriptedSpecialist(['Fancy'])
    executeToolInRenderer.mockRejectedValue(new Error('No answer from the window.'))

    const result = await (await mediaTool()).execute('m1', { request: 'Fancy castle' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(submitArtifactRun).not.toHaveBeenCalled()
    expect(result.details?.failure).toEqual({ state: 'cancelled' })
  })

  it('uses a switched-on preset and asks nothing when the request names none', async () => {
    scriptedSpecialist(['Draft Image'])

    await (await mediaTool()).execute('m1', { request: 'a castle' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Draft Image'])
  })
})

describe('Enable Request for a named Media Preset of a switched-off Tool', () => {
  beforeEach(() => {
    const catalog = structuredClone(CATALOG)
    catalog.repairData!.comfyUI!.toolSwitchedOff = true
    holdMediaSpecialist(SESSION, 'turn-1', {
      catalog,
      chatModel: { backend: 'llamaCPP', modelId: 'm', baseUrl: 'http://127.0.0.1:39101' },
      keepModelsLoaded: false,
    })
  })

  it('asks for the Tool, then for the preset, and makes the media with that preset', async () => {
    scriptedSpecialist(['Fancy'])
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await mediaTool()).execute('m1', { request: 'a castle with Fancy' }, signal)

    expect(executeToolInRenderer.mock.calls.map((call) => call[2])).toEqual([
      { kind: 'tool', name: 'comfyUI' },
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(presetsRun()).toEqual(['Fancy'])
  })
})

describe('a media call that leaves out the workflow', () => {
  it('runs the preset the request names, asking to switch it on', async () => {
    scriptedSpecialist([null])
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await mediaTool()).execute('m1', { request: 'Generate a fancy image of a dog' }, signal)

    expect(executeToolInRenderer.mock.calls.map((call) => call[2])).toEqual([
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(presetsRun()).toEqual(['Fancy'])
  })

  it('runs the default and asks nothing when the request names no preset', async () => {
    scriptedSpecialist([null])

    await (await mediaTool()).execute('m1', { request: 'Generate an image of a dog' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Draft Image'])
  })
})

describe('a media request that drops the preset the user named', () => {
  function holdWithPrompt(prompt: string) {
    holdMediaSpecialist(
      SESSION,
      'turn-1',
      {
        catalog: structuredClone(CATALOG),
        chatModel: { backend: 'llamaCPP', modelId: 'm', baseUrl: 'http://127.0.0.1:39101' },
        keepModelsLoaded: false,
      },
      prompt,
    )
  }

  it('tells the specialist which preset the user asked for', async () => {
    holdWithPrompt('generate a fancy image of a dog')
    const seen = scriptedSpecialist([])

    await (await mediaTool()).execute('m1', { request: 'Generate an image of a dog' }, signal)

    expect(seen[0].request).toContain('The user asked for the "Fancy" preset.')
  })

  it('runs that preset when the specialist picks the default', async () => {
    holdWithPrompt('generate a fancy image of a dog')
    scriptedSpecialist(['Draft Image'])
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await mediaTool()).execute('m1', { request: 'Generate an image of a dog' }, signal)

    expect(presetsRun()).toEqual(['Fancy'])
  })

  it('adds nothing when the request already names the preset', async () => {
    holdWithPrompt('generate a fancy image of a dog')
    const seen = scriptedSpecialist([])

    await (await mediaTool()).execute('m1', { request: 'A Fancy image of a dog' }, signal)

    expect(seen[0].request).not.toContain('The user asked for')
  })
})
