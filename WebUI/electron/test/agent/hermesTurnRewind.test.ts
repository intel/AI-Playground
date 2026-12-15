import { beforeEach, describe, expect, it, vi } from 'vitest'

// A Hermes rewind cuts at the turn's own prompt row. A turn that never reached Hermes has no
// row there: rewinding "the newest prompt" for it would take out the turn before.

const turnRows = new Map<string, number>()
const rewinds: (number | undefined)[] = []
const start = vi.fn(async () => 'running')

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('../../persist/hermesMirrorFile.ts', () => ({
  HERMES_PROMPT_NOT_SENT: 0,
  readHermesTurnRow: async (sessionId: string, turnId: string) =>
    turnRows.get(`${sessionId}/${turnId}`),
  forgetHermesTurnRows: async (sessionId: string, turnIds: string[]) => {
    for (const turnId of turnIds) turnRows.delete(`${sessionId}/${turnId}`)
  },
}))
vi.mock('../../persist/agentSessionFiles.ts', () => ({}))
vi.mock('../../session/sessionAgentTurns.ts', () => ({}))
vi.mock('../../agent/piAgentState.ts', () => ({ agentTurns: new Map() }))
vi.mock('../../agent/hermes/hermesIntegration.ts', () => ({
  hermesService: () => ({
    serviceIsSetUp: async () => true,
    gatewayAccess: () => undefined,
    start,
    python: () => ({ bin: 'python', env: {}, cwd: '.' }),
  }),
}))
vi.mock('../../agent/hermes/hermesRewind.ts', () => ({
  rewindHermesSession: async (_python: unknown, _sessionId: string, rowId?: number) => {
    rewinds.push(rowId)
    return { rewound: 2 }
  },
}))

const { rewindHermesTurn } = await import('../../agent/hermes/hermesTurnRewind')

beforeEach(() => {
  turnRows.clear()
  rewinds.length = 0
  start.mockClear()
})

describe('rewinding a Hermes turn', () => {
  it('leaves Hermes alone for a turn whose prompt never reached it', async () => {
    turnRows.set('s1/t2', 0)
    await rewindHermesTurn('s1', 't2')
    expect(rewinds).toEqual([])
    expect(start).not.toHaveBeenCalled()
    expect(turnRows.has('s1/t2')).toBe(false)
  })

  it("cuts at the turn's recorded prompt row", async () => {
    turnRows.set('s1/t2', 42)
    await rewindHermesTurn('s1', 't2')
    expect(rewinds).toEqual([42])
  })

  it("cuts at a mirrored dashboard turn's row, named in its id", async () => {
    await rewindHermesTurn('s1', 'hermes-s1-7')
    expect(rewinds).toEqual([7])
  })

  it('falls back to the newest prompt only for a turn with nothing recorded', async () => {
    await rewindHermesTurn('s1', 'from-an-older-build')
    expect(rewinds).toEqual([undefined])
  })
})
