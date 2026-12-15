import { describe, expect, it } from 'vitest'
import type { StreamChunk } from '../../agent/piStreamTranslate'
import {
  aipgToolNameOf,
  createHermesStreamTranslator,
  readSseEvents,
  type HermesRunEvent,
} from '../../agent/hermes/hermesStreamTranslate'

// A Hermes run reaches the renderer through the Pi translator, so these assert the chunks Agent
// Mode renders: text, reasoning, tool cards under the AIPG tool name, and a settled finish.

function run(
  events: HermesRunEvent[],
  options: { aipgToolNames?: string[]; takeAipgResult?: (name: string) => unknown } = {},
) {
  const chunks: StreamChunk[] = []
  const approvals: HermesRunEvent[] = []
  const translator = createHermesStreamTranslator({
    emit: (chunk) => chunks.push(chunk),
    model: 'LFM2.5-350M-Q4_K_M.gguf',
    onApprovalRequest: (event) => approvals.push(event),
    ...options,
  })
  for (const event of events) {
    translator.handle(event)
    if (translator.isTerminal(event)) break
  }
  translator.finish()
  return { chunks, approvals, types: chunks.map((chunk) => String(chunk.type)) }
}

const textOf = (chunks: StreamChunk[], type: string) =>
  chunks
    .filter((chunk) => chunk.type === type)
    .map((chunk) => String((chunk as { delta?: string }).delta ?? ''))
    .join('')

describe('Hermes run events as Agent Mode chunks', () => {
  it('streams text deltas as one text part and closes the turn', () => {
    const { chunks, types } = run([
      { event: 'message.delta', delta: 'Hello ' },
      { event: 'message.delta', delta: 'there' },
      { event: 'run.completed', output: 'Hello there', usage: { input_tokens: 5 } },
    ])
    expect(textOf(chunks, 'text-delta')).toBe('Hello there')
    expect(types).toContain('text-end')
    expect(types.at(-1)).toBe('finish')
  })

  it('falls back to the run output when nothing was streamed', () => {
    const { chunks } = run([{ event: 'run.completed', output: 'Only the output' }])
    expect(textOf(chunks, 'text-delta')).toBe('Only the output')
  })

  it('renders reasoning as a reasoning part', () => {
    const { chunks } = run([
      { event: 'reasoning.available', text: 'Thinking it over' },
      { event: 'message.delta', delta: 'Answer' },
      { event: 'run.completed' },
    ])
    expect(textOf(chunks, 'reasoning-delta')).toBe('Thinking it over')
    expect(textOf(chunks, 'text-delta')).toBe('Answer')
  })

  it('names an AIPG MCP tool by its own name and returns its full result', () => {
    const result = {
      content: [{ type: 'text', text: 'Generated 1 image.' }],
      details: { items: [{ path: 'images/cover.png' }] },
    }
    const { chunks } = run(
      [
        { event: 'tool.started', tool: 'mcp__aipg__generateimage', tool_call_id: 'c1' },
        { event: 'tool.completed', tool: 'mcp__aipg__generateimage', tool_call_id: 'c1' },
        { event: 'run.completed', output: 'Done' },
      ],
      { aipgToolNames: ['generateImage'], takeAipgResult: () => result },
    )
    const input = chunks.find((chunk) => chunk.type === 'tool-input-available') as
      { toolName?: string } | undefined
    expect(input?.toolName).toBe('generateImage')
    const output = chunks.find((chunk) => chunk.type === 'tool-output-available') as
      { output?: unknown } | undefined
    expect(JSON.stringify(output?.output)).toContain('images/cover.png')
  })

  it('keeps Hermes-native tools under their own names with a summary result', () => {
    const { chunks } = run([
      { event: 'tool.started', tool: 'terminal', preview: 'ls', tool_call_id: 't1' },
      { event: 'tool.completed', tool: 'terminal', duration: 0.4, tool_call_id: 't1' },
      { event: 'run.completed' },
    ])
    const input = chunks.find((chunk) => chunk.type === 'tool-input-available') as
      { toolName?: string } | undefined
    expect(input?.toolName).toBe('terminal')
    const output = chunks.find((chunk) => chunk.type === 'tool-output-available')
    expect(JSON.stringify(output)).toContain('Done in 0.4s.')
  })

  it("records the name Hermes ran, which tells AIPG's tool from Hermes' own of the same name", () => {
    const { chunks } = run(
      [
        { event: 'tool.started', tool: 'mcp__aipg__web_search', tool_call_id: 'a1' },
        { event: 'tool.completed', tool: 'mcp__aipg__web_search', tool_call_id: 'a1' },
        { event: 'tool.started', tool: 'web_search', preview: '{"q":"news"}', tool_call_id: 'n1' },
        { event: 'tool.completed', tool: 'web_search', tool_call_id: 'n1' },
        { event: 'run.completed' },
      ],
      { aipgToolNames: ['web_search'] },
    )
    const inputs = chunks.filter((chunk) => chunk.type === 'tool-input-available') as {
      toolName?: string
      input?: { hermesTool?: string; preview?: string }
    }[]
    expect(inputs.map((input) => [input.toolName, input.input?.hermesTool])).toEqual([
      ['web_search', 'mcp__aipg__web_search'],
      ['web_search', 'web_search'],
    ])
    expect(inputs[1].input?.preview).toBe('{"q":"news"}')
  })

  it('hands approval requests to the caller', () => {
    const { approvals } = run([
      { event: 'approval.request', command: 'rm -rf /', request_id: 'r1' },
      { event: 'run.completed' },
    ])
    expect(approvals).toHaveLength(1)
  })

  it('treats failure, cancel and interrupt as terminal', () => {
    const translator = createHermesStreamTranslator({ emit: () => {} })
    for (const event of ['run.failed', 'run.cancelled', 'run.interrupted', 'run.completed']) {
      expect(translator.isTerminal({ event })).toBe(true)
    }
    expect(translator.isTerminal({ event: 'message.delta' })).toBe(false)
  })
})

describe('context occupancy', () => {
  it('reports the latest call as the gauge reading, live and at the finish', () => {
    const chunks: StreamChunk[] = []
    const translator = createHermesStreamTranslator({ emit: (chunk) => chunks.push(chunk) })
    translator.stepUsage({ inputTokens: 900, outputTokens: 10, cacheReadTokens: 0 }, 65536)
    translator.stepUsage({ inputTokens: 1200, outputTokens: 34, cacheReadTokens: 800 }, 65536)
    translator.handle({ event: 'run.completed', output: 'ok', usage: { input_tokens: 2100 } })
    translator.finish()

    const live = chunks.filter((chunk) => chunk.type === 'message-metadata')
    expect(live).toHaveLength(2)
    const finish = chunks.find((chunk) => chunk.type === 'finish') as {
      messageMetadata: Record<string, unknown>
    }
    expect(finish.messageMetadata).toMatchObject({
      contextUsage: { tokens: 1234, contextWindow: 65536 },
      lastStep: { inputTokens: 1200, outputTokens: 34, cacheReadTokens: 800 },
      usage: { inputTokens: 2100 },
    })
  })
})

describe('answer metrics', () => {
  it("carries the turn's timings and compute window on the finish", () => {
    const chunks: StreamChunk[] = []
    const translator = createHermesStreamTranslator({ emit: (chunk) => chunks.push(chunk) })
    translator.handle({ event: 'message.delta', delta: 'hi' })
    translator.handle({ event: 'run.completed', output: 'hi' })
    const timings = {
      cache_n: 0,
      prompt_n: 10,
      prompt_ms: 50,
      prompt_per_token_ms: 5,
      prompt_per_second: 200,
      predicted_n: 20,
      predicted_ms: 400,
      predicted_per_token_ms: 20,
      predicted_per_second: 50,
    }
    const compute = { sampleCount: 3, gpuMemPeakMiB: 4096 }
    translator.finish({ timings, compute })

    const finish = chunks.find((chunk) => chunk.type === 'finish') as {
      messageMetadata: Record<string, unknown>
    }
    expect(finish.messageMetadata).toMatchObject({ timings, compute: { gpuMemPeakMiB: 4096 } })
  })
})

describe('aipgToolNameOf', () => {
  it('maps only the aipg server prefix, case-insensitively', () => {
    const known = ['generateImage', 'editImage']
    expect(aipgToolNameOf('mcp__aipg__editImage', known)).toBe('editImage')
    expect(aipgToolNameOf('mcp__aipg__EDITIMAGE', known)).toBe('editImage')
    expect(aipgToolNameOf('mcp__other__editImage', known)).toBeUndefined()
    expect(aipgToolNameOf('generateImage', known)).toBeUndefined()
  })
})

describe('readSseEvents', () => {
  it('parses data blocks split across chunks and skips non-JSON', async () => {
    const encoder = new TextEncoder()
    async function* body() {
      yield encoder.encode('data: {"event":"message.delta","del')
      yield encoder.encode('ta":"a"}\n\n: keepalive\n\ndata: not json\n\n')
      yield encoder.encode('data: {"event":"run.completed"}\r\n\r\n')
    }
    const events: HermesRunEvent[] = []
    for await (const event of readSseEvents(body())) events.push(event)
    expect(events.map((event) => event.event)).toEqual(['message.delta', 'run.completed'])
  })
})
