import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import type { AgentToolSpec } from '@/types/agentIpc'
import type { ComfyUiPreset } from '@/lib/presetSchemas'
import {
  ENABLE_REQUEST_TOOL,
  SWITCHED_OFF_MEDIA_PRESET_NOTE as SWITCHED_OFF_NOTE,
} from '@/types/agentCapabilities'
import type { ArtifactRunResult } from '../../artifact/runner'
import type { MediaTurnSource } from '../../agent/capabilities/mediaTurnSource'

// An Enable Request for a switched-off Media Preset with delegation off: the direct
// generateImage tool and the in-process Comfy run are real; the artifact run and the
// renderer's answer are stubbed.

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => os.tmpdir()) },
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

const submitArtifactRun = vi.fn<(payload: unknown) => Promise<ArtifactRunResult>>()
vi.mock('../../kernel/orchestrator.ts', () => ({
  submitArtifactRun: (payload: unknown) => submitArtifactRun(payload),
  cancelArtifactRun: vi.fn(),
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

const { buildDirectMediaTools, setMediaCatalogProvider } =
  await import('../../agent/capabilities/mediaDirect.ts')
const { holdDirectMediaTurn, releaseDirectMediaTurn } =
  await import('../../agent/capabilities/directMediaTurn.ts')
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

const GENERATE: AgentToolSpec = {
  name: 'generateImage',
  description: 'generate an image',
  inputSchema: { type: 'object' },
  defaultWorkflow: 'Draft Image',
  allowedWorkflows: ['Draft Image'],
  switchedOffWorkflows: ['Fancy'],
}

type BuiltTool = {
  description: string
  execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
}

async function generateTool(
  spec = GENERATE,
  media: MediaTurnSource = turnMediaSource(SESSION),
): Promise<BuiltTool> {
  const host = {
    sessionId: SESSION,
    media,
    workspaceDir: os.tmpdir(),
    toolSpecs: [spec],
    agentDir: os.tmpdir(),
    keepModelsLoaded: false,
  }
  const [tool] = (await buildDirectMediaTools(host, [spec])) as unknown as BuiltTool[]
  return tool
}

function parseOutput(output: unknown): Record<string, unknown> {
  return JSON.parse((output as { content: Array<{ text: string }> }).content[0].text)
}

function presetsRun(): string[] {
  return submitArtifactRun.mock.calls.map(
    ([payload]) => (payload as { preset: { name: string } }).preset.name,
  )
}

const signal = new AbortController().signal

beforeEach(() => {
  vi.clearAllMocks()
  setMediaCatalogProvider(async () => ({
    comfy: new Map([preset('Draft Image'), preset('Fancy')].map((p) => [p.name, p])),
    chat: new Map(),
  }))
  submitArtifactRun.mockImplementation(async () => ({
    state: 'completed',
    items: [
      { id: 'i1', type: 'image', state: 'done', mode: 'imageGen', imageUrl: 'x.png', settings: {} },
    ] as ArtifactRunResult['items'],
  }))
  holdDirectMediaTurn(SESSION, 'turn-1', [GENERATE])
})

afterEach(() => releaseDirectMediaTurn(SESSION))

describe('Enable Request for a Media Preset with delegation off', () => {
  it('lists the switched-off Media Preset to the model, marked as such', async () => {
    expect((await generateTool()).description).toContain(`Fancy (${SWITCHED_OFF_NOTE})`)
  })

  it('asks once naming the preset, and on yes runs it in the same Turn', async () => {
    executeToolInRenderer.mockResolvedValue({ enabled: true })
    const tool = await generateTool()

    await tool.execute('c1', { workflow: 'Fancy', prompt: 'a castle' }, signal)
    await tool.execute('c2', { workflow: 'Fancy', prompt: 'another' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(executeToolInRenderer).toHaveBeenCalledWith(
      SESSION,
      ENABLE_REQUEST_TOOL,
      { kind: 'mediaPreset', name: 'Fancy' },
      expect.any(String),
      expect.anything(),
    )
    expect(presetsRun()).toEqual(['Fancy', 'Fancy'])
  })

  it('on no returns the declined result and does not ask again in that Turn', async () => {
    executeToolInRenderer.mockResolvedValue({ enabled: false })
    const tool = await generateTool()

    const first = parseOutput(await tool.execute('c1', { workflow: 'Fancy', prompt: 'x' }, signal))
    const second = parseOutput(await tool.execute('c2', { workflow: 'Fancy', prompt: 'y' }, signal))

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(submitArtifactRun).not.toHaveBeenCalled()
    for (const output of [first, second]) {
      expect(output).toMatchObject({ success: false, state: 'cancelled', declined: true })
      expect(output.message).not.toContain('not enabled for this agent')
    }
  })

  it('asks each Media Preset under the tool call that asked for it', async () => {
    holdDirectMediaTurn(SESSION, 'turn-1', [
      { ...GENERATE, switchedOffWorkflows: ['Fancy', 'Noir'] },
    ])
    setMediaCatalogProvider(async () => ({
      comfy: new Map(['Draft Image', 'Fancy', 'Noir'].map((name) => [name, preset(name)])),
      chat: new Map(),
    }))
    executeToolInRenderer.mockResolvedValue({ enabled: false })
    const tool = await generateTool()

    await tool.execute('c1', { workflow: 'Fancy', prompt: 'x' }, signal)
    await tool.execute('c2', { workflow: 'Noir', prompt: 'y' }, signal)

    expect(executeToolInRenderer.mock.calls.map(([, , , toolCallId]) => toolCallId)).toEqual([
      'c1',
      'c2',
    ])
  })

  it('asks again in the next Turn after a no', async () => {
    executeToolInRenderer.mockResolvedValue({ enabled: false })
    const tool = await generateTool()
    await tool.execute('c1', { workflow: 'Fancy', prompt: 'x' }, signal)

    releaseDirectMediaTurn(SESSION, 'turn-1')
    holdDirectMediaTurn(SESSION, 'turn-2', [GENERATE])
    await tool.execute('c2', { workflow: 'Fancy', prompt: 'x' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(2)
  })

  it("runs a preset the Turn's settings switched on since the tool was built", async () => {
    const tool = await generateTool()
    releaseDirectMediaTurn(SESSION, 'turn-1')
    holdDirectMediaTurn(SESSION, 'turn-2', [
      { ...GENERATE, allowedWorkflows: ['Draft Image', 'Fancy'], switchedOffWorkflows: [] },
    ])

    await tool.execute('c1', { workflow: 'Fancy', prompt: 'x' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Fancy'])
  })

  it('uses a switched-on preset and asks nothing when the call names none', async () => {
    await (await generateTool()).execute('c1', { prompt: 'a castle' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Draft Image'])
  })
})

describe('a switched-off image Tool with delegation off', () => {
  const OFF: AgentToolSpec = { ...GENERATE, switchedOffTool: 'comfyUI' }

  beforeEach(() => {
    releaseDirectMediaTurn(SESSION)
    holdDirectMediaTurn(SESSION, 'turn-1', [OFF])
  })

  it('carries no switched-off note: the tool is hidden until the capabilities tool asks', async () => {
    expect((await generateTool(OFF)).description).not.toContain('Switched off in this Session')
  })

  it('asks only for the Media Preset once called, the Tool having been asked for already', async () => {
    executeToolInRenderer.mockResolvedValue({ enabled: true })
    await (await generateTool(OFF)).execute('c1', { workflow: 'Fancy', prompt: 'x' }, signal)

    expect(executeToolInRenderer.mock.calls.map(([, , target]) => target)).toEqual([
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(presetsRun()).toEqual(['Fancy'])
  })
})

describe('a direct media call that names no workflow', () => {
  it('runs the preset the prompt names, asking to switch it on', async () => {
    holdDirectMediaTurn(SESSION, 'turn-1', [GENERATE], 'Generate a fancy image of a dog')
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await generateTool()).execute('c1', { prompt: 'a dog' }, signal)

    expect(executeToolInRenderer.mock.calls.map((call) => call[2])).toEqual([
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(presetsRun()).toEqual(['Fancy'])
  })

  it('runs the default and asks nothing when the prompt names no preset', async () => {
    holdDirectMediaTurn(SESSION, 'turn-1', [GENERATE], 'Generate an image of a dog')

    await (await generateTool()).execute('c1', { prompt: 'a dog' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Draft Image'])
  })

  it('runs the preset the prompt names over the default the model copied', async () => {
    holdDirectMediaTurn(SESSION, 'turn-1', [GENERATE], 'Generate a fancy image of a dog')
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await generateTool()).execute('c1', { workflow: 'Draft Image', prompt: 'a dog' }, signal)

    expect(presetsRun()).toEqual(['Fancy'])
  })

  it('runs the listed preset a workflow names with its media type suffix', async () => {
    holdDirectMediaTurn(SESSION, 'turn-1', [GENERATE], 'Generate an image of a dog')

    await (
      await generateTool()
    ).execute('c1', { workflow: 'Draft Image (image)', prompt: 'a dog' }, signal)

    expect(presetsRun()).toEqual(['Draft Image'])
  })

  it('keeps another preset the model picked over one the prompt names', async () => {
    const spec = { ...GENERATE, allowedWorkflows: ['Draft Image', 'Photo'] }
    setMediaCatalogProvider(async () => ({
      comfy: new Map(
        [preset('Draft Image'), preset('Fancy'), preset('Photo')].map((p) => [p.name, p]),
      ),
      chat: new Map(),
    }))
    holdDirectMediaTurn(SESSION, 'turn-1', [spec], 'Generate a fancy image of a dog')

    await (await generateTool(spec)).execute('c1', { workflow: 'Photo', prompt: 'a dog' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Photo'])
  })
})

describe('a toolset that asks nothing (the Hermes dashboard)', () => {
  const dashboard = () =>
    ownedMediaSource({
      sessionId: SESSION,
      workspaceDir: os.tmpdir(),
      modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
      toolSpecs: [GENERATE],
    })

  beforeEach(() => releaseDirectMediaTurn(SESSION))

  it('refuses a switched-off Media Preset without asking', async () => {
    const tool = await generateTool(GENERATE, dashboard())

    const output = parseOutput(
      await tool.execute('c1', { workflow: 'Fancy', prompt: 'a castle' }, signal),
    )

    expect(JSON.stringify(output)).toContain("Workflow 'Fancy' is not enabled")
    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(submitArtifactRun).not.toHaveBeenCalled()
  })

  it('runs a switched-on Media Preset', async () => {
    const tool = await generateTool(GENERATE, dashboard())

    await tool.execute('c1', { workflow: 'Draft Image', prompt: 'a castle' }, signal)

    expect(presetsRun()).toEqual(['Draft Image'])
  })
})
