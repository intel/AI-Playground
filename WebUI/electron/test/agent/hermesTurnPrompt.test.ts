import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Delete and Regenerate rewind a Hermes turn by its prompt's row in Hermes' own conversation, so
// a turn has to say whether its prompt ever reached Hermes. A stop is never a failure, either.

const turnRows = new Map<string, number>()
const chunks: { type: string }[] = []
const ends: { outcome: string }[] = []
const agentTurns = new Map<string, { abort: AbortController }>()
let startForRun: (
  catalog: string,
  hooks: { signal?: AbortSignal; onWaiting?: () => void },
) => Promise<string>
let gatewayUrl = ''

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('../../kernel/kernelBus.ts', () => ({
  beginAgentTurnSnapshot: vi.fn(),
  emitActivity: vi.fn(),
  emitAgentChunk: (_sessionId: string, _turnId: string, chunk: { type: string }) =>
    chunks.push(chunk),
  emitAgentTurnDone: vi.fn(),
  emitAgentTurnRewound: vi.fn(),
  emitAgentTurnState: vi.fn(),
}))
vi.mock('../../persist/hermesMirrorFile.ts', () => ({
  HERMES_PROMPT_NOT_SENT: 0,
  writeHermesTurnRow: async (sessionId: string, turnId: string, row: number) => {
    turnRows.set(`${sessionId}/${turnId}`, row)
  },
  forgetHermesTurnRows: async (sessionId: string, turnIds: string[]) => {
    for (const turnId of turnIds) turnRows.delete(`${sessionId}/${turnId}`)
  },
}))
vi.mock('../../kernel/orchestrator.ts', () => ({
  submitTextRequest: async () => undefined,
  finishTextRequest: vi.fn(),
  turnQueueHolder: () => undefined,
}))
vi.mock('../../chat/chatReadiness.ts', () => ({
  ensureChatBackendReady: async () => undefined,
  setTurnChatBackendLoad: vi.fn(),
}))
vi.mock('../../agent/piAgentState.ts', () => ({ agentTurns }))
vi.mock('../../agent/piSessionLifecycle.ts', () => ({
  storedAttachmentsFolder: async () => ({ dir: os.tmpdir(), reference: '@attachments' }),
}))
vi.mock('../../agent/agentModelConsent.ts', () => ({
  downloadedMissingReadinessModels: async () => false,
}))
vi.mock('../../agent/agentTurnOutcome.ts', () => ({
  reportAgentTurnEnd: (end: { outcome: string }) => ends.push(end),
}))
vi.mock('../../agent/turnSummary.ts', () => ({
  agentTurnSummary: () => ({}),
  writeTurnSummary: vi.fn(),
}))
vi.mock('../../agent/capabilities/mediaSpecialistCatalog.ts', () => ({
  holdMediaSpecialist: vi.fn(),
  mediaSpecialistSetup: () => undefined,
  releaseMediaSpecialist: vi.fn(),
}))
vi.mock('../../agent/capabilities/mediaTurnSource.ts', () => ({ turnMediaSource: () => undefined }))
vi.mock('../../agent/capabilities/directMediaTurn.ts', () => ({
  holdDirectMediaTurn: vi.fn(),
  releaseDirectMediaTurn: vi.fn(),
}))
vi.mock('../../agent/hermes/hermesIntegration.ts', () => ({
  hermesIntegration: async () => ({ proxy: { setTarget: vi.fn() }, mcp: { setTurn: vi.fn() } }),
  hermesService: () => ({
    serviceIsSetUp: async () => true,
    prepareRun: async () => undefined,
    startForRun: (catalog: string, hooks: { signal?: AbortSignal; onWaiting?: () => void }) =>
      startForRun(catalog, hooks),
    get baseUrl() {
      return gatewayUrl
    },
    getApiKey: () => 'key',
    gatewayAccess: () => undefined,
  }),
  hermesCloudProviderLabel: async () => undefined,
}))
vi.mock('../../agent/hermes/hermesAipgTools.ts', () => ({
  aipgToolsFor: async () => ({
    tools: [],
    skills: [],
    capabilityIds: [],
    catalog: '',
    documentSearch: false,
  }),
}))
vi.mock('../../agent/hermes/hermesRunInput.ts', () => ({
  hermesRunInput: (prompt: string) => prompt,
}))
vi.mock('../../agent/hermes/hermesInstructions.ts', () => ({ hermesInstructions: () => '' }))
vi.mock('../../agent/hermes/hermesProxyTarget.ts', () => ({
  hermesContextWindow: () => 65_536,
  hermesProxyTarget: () => ({ id: 'model' }),
}))
vi.mock('../../agent/hermes/hermesSessionMirror.ts', () => ({
  markHermesSessionMirrored: async () => undefined,
}))
vi.mock('../../agent/hermes/hermesTurnRewind.ts', () => ({
  rewindHermesTurn: async () => undefined,
}))

const { startHermesTurn } = await import('../../agent/hermes/hermesTurnRunner')

const SESSION = 'aipg-agent-prompt'
const config = {
  sessionId: SESSION,
  workspaceDir: fs.realpathSync(os.tmpdir()),
  harness: 'hermes',
  modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
} as never

let refuseRuns = false
let server: http.Server

beforeEach(async () => {
  turnRows.clear()
  chunks.length = 0
  ends.length = 0
  agentTurns.clear()
  refuseRuns = false
  startForRun = async () => 'running'
  server = http.createServer((req, res) => {
    if (req.url === '/v1/runs') {
      if (refuseRuns) return res.writeHead(400).end('bad request')
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ run_id: 'run-1' }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ event: 'run.completed', output: 'hi' })}\n\n`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  gatewayUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe("a Hermes turn's prompt", () => {
  it('is marked as never sent when Hermes refuses the run', async () => {
    refuseRuns = true
    const result = await startHermesTurn('t1', 'hello', config)
    expect(result.success).toBe(false)
    expect(turnRows.get(`${SESSION}/t1`)).toBe(0)
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(true)
  })

  it('is marked as never sent when the gateway does not start', async () => {
    startForRun = async () => 'failed'
    await startHermesTurn('t1', 'hello', config)
    expect(turnRows.get(`${SESSION}/t1`)).toBe(0)
  })

  it('loses that mark once Hermes accepted the run', async () => {
    const result = await startHermesTurn('t1', 'hello', config)
    expect(result.success).toBe(true)
    expect(turnRows.has(`${SESSION}/t1`)).toBe(false)
  })
})

describe('cancelling a Hermes turn while it waits for the gateway', () => {
  it('ends quietly, as a cancelled turn with no error answer', async () => {
    let waiting!: () => void
    const isWaiting = new Promise<void>((resolve) => (waiting = resolve))
    startForRun = (_catalog, { signal, onWaiting }) => {
      onWaiting?.()
      waiting()
      return new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('Turn cancelled.'))),
      )
    }
    const turn = startHermesTurn('t1', 'hello', config)
    await isWaiting
    agentTurns.get(SESSION)?.abort.abort()
    await turn
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false)
    expect(ends).toEqual([expect.objectContaining({ outcome: 'cancelled' })])
    expect(turnRows.get(`${SESSION}/t1`)).toBe(0)
  })
})
