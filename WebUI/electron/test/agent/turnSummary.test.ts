import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentModeTurnConfig } from '@/types/agentIpc'

// A Turn Summary is the one line a Bug Report can read to learn what a turn ran with and how it
// ended, so its shape is the contract with the report.

const info = vi.fn()
vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info, warn: vi.fn(), error: vi.fn() },
}))

const { agentTurnSummary, dashboardTurnSummary, parseTurnSummaryLine, writeTurnSummary } =
  await import('../../agent/turnSummary')

const STARTED = new Date('2026-12-11T09:00:00.000Z')
const ENDED = new Date('2026-12-11T09:01:30.500Z')

function config(overrides: Partial<AgentModeTurnConfig> = {}): AgentModeTurnConfig {
  return {
    sessionId: 'aipg-agent-1',
    sessionRef: 'session-1',
    workspaceDir: '/home/someone/AI-Playground/sessions/one',
    presetName: 'Assistant',
    capabilities: ['web', 'media'],
    modelConfig: {
      source: 'local',
      model: 'qwen3.5-9b',
      baseUrl: 'http://127.0.0.1:39100/v1',
      backend: 'llamaCPP',
      device: 'GPU.0',
      deviceName: 'Intel Arc B580',
      contextWindow: 32768,
      samplingParams: { chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'low' } },
    },
    ...overrides,
  }
}

beforeEach(() => info.mockClear())

describe('a Pi turn summary', () => {
  it('names the Session, model, tools and times of a completed turn', () => {
    const summary = agentTurnSummary({
      config: config(),
      turnId: 't1',
      harness: 'pi',
      contextWindow: 32768,
      toolNames: ['web_fetch', 'media'],
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't1', outcome: 'completed', reply: 'secret reply' },
    })
    expect(summary).toEqual({
      sessionRef: 'session-1',
      harnessSessionId: 'aipg-agent-1',
      turnId: 't1',
      harness: 'pi',
      origin: 'app',
      preset: 'Assistant',
      modelSource: 'local',
      backend: 'llamaCPP',
      model: 'qwen3.5-9b',
      device: 'GPU.0',
      deviceName: 'Intel Arc B580',
      contextWindow: 32768,
      thinking: true,
      reasoningEffort: 'low',
      capabilities: ['media', 'web'],
      toolNames: ['media', 'web_fetch'],
      startedAt: '2026-12-11T09:00:00.000Z',
      endedAt: '2026-12-11T09:01:30.500Z',
      outcome: 'completed',
    })
    expect(JSON.stringify(summary)).not.toContain('secret reply')
    expect(JSON.stringify(summary)).not.toContain('/home/someone')
  })

  it("keeps Pi's own file and shell tools apart from the AI Playground tools", () => {
    const summary = agentTurnSummary({
      config: config(),
      turnId: 't1',
      harness: 'pi',
      contextWindow: 32768,
      toolNames: ['read', 'web_fetch', 'bash', 'media'],
      builtinToolNames: ['read', 'write', 'edit', 'bash'],
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't1', outcome: 'completed' },
    })
    expect(summary.toolNames).toEqual(['media', 'web_fetch'])
    expect(summary.harnessToolNames).toEqual(['bash', 'read'])
  })

  it('records the thinking the live session sent once the planning phase switched it off', () => {
    const summary = agentTurnSummary({
      config: config(),
      turnId: 't1',
      harness: 'pi',
      contextWindow: 32768,
      toolNames: [],
      samplingParams: { chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'low' } },
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't1', outcome: 'completed' },
    })
    expect(summary.thinking).toBe(false)
  })
})

describe('a Hermes turn summary', () => {
  it('lists the capabilities Hermes carried, not the ones the Session asked for', () => {
    const summary = agentTurnSummary({
      config: config({ capabilities: ['web', 'memory', 'media'] }),
      turnId: 't2',
      harness: 'hermes',
      contextWindow: 64000,
      capabilities: ['web', 'media'],
      toolNames: ['web_search', 'media'],
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't2', outcome: 'completed' },
    })
    expect(summary.capabilities).toEqual(['media', 'web'])
    expect(summary).toMatchObject({
      harness: 'hermes',
      contextWindow: 64000,
      fileTools: true,
      toolSearch: false,
    })
  })

  it('says a cloud turn searched its tools, and which provider served it', () => {
    const summary = agentTurnSummary({
      config: config({
        modelConfig: {
          source: 'cloud',
          model: 'gpt-x',
          upstreamBaseUrl: 'https://api.example.com/v1',
          providerId: 'example',
          authStyle: 'bearer',
          reasoningEnabled: false,
        },
        taskRun: { taskName: 'Morning digest' },
      }),
      turnId: 't3',
      harness: 'hermes',
      contextWindow: 128000,
      toolNames: [],
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't3', outcome: 'completed' },
    })
    expect(summary).toMatchObject({
      origin: 'task-run',
      modelSource: 'cloud',
      backend: 'cloud',
      cloudProvider: 'example',
      model: 'gpt-x',
      thinking: false,
      toolSearch: true,
    })
    expect(summary.capabilities).toBeUndefined()
    expect(summary.device).toBeUndefined()
  })
})

describe('how a turn ended', () => {
  function failedWith(error: string) {
    return agentTurnSummary({
      config: config({ answer: { channel: 'telegram' } }),
      turnId: 't4',
      harness: 'pi',
      contextWindow: 32768,
      toolNames: [],
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't4', outcome: 'failed', error },
    })
  }

  it('carries the error of a failed turn with the home folder replaced by ~', () => {
    const file = path.join(os.homedir(), 'My Docs', 'x.json')
    expect(failedWith(`ENOENT: open ${file}; see https://example.com/help`)).toMatchObject({
      origin: 'channel',
      outcome: 'failed',
      error: `ENOENT: open ${path.join('~', 'My Docs', 'x.json')}; see https://example.com/help`,
    })
  })

  it('keeps routes and paths outside the home folder', () => {
    expect(failedWith('HTTP 500 from POST /v1/chat/completions').error).toBe(
      'HTTP 500 from POST /v1/chat/completions',
    )
  })

  it('records a turn cancelled before it ran', () => {
    const summary = agentTurnSummary({
      config: config(),
      turnId: 't5',
      harness: 'hermes',
      contextWindow: 64000,
      toolNames: [],
      startedAt: STARTED,
      endedAt: ENDED,
      end: { sessionId: 'aipg-agent-1', turnId: 't5', outcome: 'cancelled' },
    })
    expect(summary.outcome).toBe('cancelled')
    expect(summary.error).toBeUndefined()
    expect(summary.capabilities).toBeUndefined()
  })
})

describe('a dashboard turn the mirror copied', () => {
  it('says it came from the dashboard, with neither a start nor the tools it was offered', () => {
    const summary = dashboardTurnSummary({
      sessionRef: 'session-1',
      harnessSessionId: 'aipg-agent-1',
      turnId: 'hermes-aipg-agent-1-3',
      preset: 'Assistant',
      endedAt: ENDED,
    })
    expect(summary).toEqual({
      sessionRef: 'session-1',
      harnessSessionId: 'aipg-agent-1',
      turnId: 'hermes-aipg-agent-1-3',
      harness: 'hermes',
      origin: 'dashboard',
      preset: 'Assistant',
      endedAt: '2026-12-11T09:01:30.500Z',
      outcome: 'completed',
    })
    expect(
      parseTurnSummaryLine(`2026-12-11T09:01:30.500Z|turn-summary|${JSON.stringify(summary)}`),
    ).toEqual(summary)
  })
})

describe('the Turn Summary line', () => {
  const summary = dashboardTurnSummary({
    harnessSessionId: 'aipg-agent-1',
    turnId: 't6',
    endedAt: ENDED,
  })

  it('goes to the log file under its own source, whatever the log level', () => {
    writeTurnSummary(summary)
    expect(info).toHaveBeenCalledWith(JSON.stringify(summary), 'turn-summary', true, true)
  })

  it('reads back from a line of the app log file', () => {
    const line = `2026-12-11T09:01:30.600Z|turn-summary|${JSON.stringify(summary)}`
    expect(parseTurnSummaryLine(line)).toEqual(summary)
    expect(parseTurnSummaryLine(`${line}\r`)).toEqual(summary)
  })

  it('ignores lines of other sources and lines that are not a summary', () => {
    expect(
      parseTurnSummaryLine(`2026-12-11T09:01:30.600Z|hermes-agent|${JSON.stringify(summary)}`),
    ).toBeNull()
    expect(parseTurnSummaryLine('2026-12-11T09:01:30.600Z|turn-summary|{"turnId":')).toBeNull()
    expect(parseTurnSummaryLine('2026-12-11T09:01:30.600Z|turn-summary|{"turnId":"x"}')).toBeNull()
    expect(parseTurnSummaryLine('continuation of an earlier message')).toBeNull()
  })
})
