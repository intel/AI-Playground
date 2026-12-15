import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'

const watermarks = new Map<string, number>()
const turnRows = new Map<string, number>()
const record = { id: 's1', workspaceDir: '/w', sessionRef: 'ref1', presetName: 'Assistant' }
const recordMessages: unknown[] = []
const appended: unknown[][] = []
const settled: unknown[] = []
const agentTurns = new Map<string, unknown>()

vi.mock('../../persist/agentSessionFiles', () => ({
  readAgentSessionRecord: async (id: string) =>
    id === 's1' ? { ...record, messages: recordMessages } : null,
  appendAgentSessionMessages: async (_id: string, messages: unknown[]) => {
    appended.push(messages)
    return true
  },
}))
vi.mock('../../persist/hermesMirrorFile', () => ({
  readHermesWatermark: async (id: string) => watermarks.get(id),
  writeHermesWatermark: async (id: string, rowId: number) => {
    watermarks.set(id, Math.max(watermarks.get(id) ?? -1, rowId))
  },
  readHermesTurnRow: async (id: string, turnId: string) => turnRows.get(`${id}/${turnId}`),
  writeHermesTurnRow: async (id: string, turnId: string, rowId: number) => {
    turnRows.set(`${id}/${turnId}`, rowId)
  },
}))
vi.mock('../../session/sessionAgentTurns', () => ({
  trackAgentTurnInSession: (turn: unknown) => ({
    settle: async (end: unknown) => {
      settled.push({ turn, end })
    },
  }),
}))
vi.mock('../../agent/piAgentState', () => ({ agentTurns }))
vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const {
  bootstrapWatermark,
  completeExchanges,
  hermesTurnRow,
  markHermesSessionMirrored,
  mirrorHermesSession,
  turnAskRow,
} = await import('../../agent/hermes/hermesSessionMirror')
const {
  recordDashboardMedia,
  recordDashboardToolResult,
  resetDashboardResultsForTest,
  setDashboardToolNames,
} = await import('../../agent/hermes/hermesDashboardResults')

// Turns typed in Hermes' dashboard land in the session AIPG runs; the mirror copies them into
// its AIPG Session once, and never copies back a turn AIPG ran itself.

const AIPG_TURN = [
  { id: 1, role: 'user', content: 'hi there' },
  { id: 2, role: 'assistant', content: 'Hey! What can I help you with today?' },
]
const DASHBOARD_TURN = [
  { id: 3, role: 'user', content: 'haiku about giraffes' },
  {
    id: 4,
    role: 'assistant',
    content: '',
    reasoning: 'A haiku is 5-7-5.',
    tool_calls: [{ id: 'c1', function: { name: 'todo', arguments: '{"x":1}' } }],
  },
  { id: 5, role: 'tool', tool_call_id: 'c1', tool_name: 'todo', content: 'ok' },
  { id: 6, role: 'assistant', content: 'Long neck reaches up' },
]

let rows: Record<string, unknown>[] = []
let server: http.Server
let access: { baseUrl: string; headers: Record<string, string> }

beforeEach(async () => {
  resetDashboardResultsForTest()
  watermarks.clear()
  turnRows.clear()
  recordMessages.splice(0, recordMessages.length, { role: 'user' }, { role: 'assistant' })
  appended.length = 0
  settled.length = 0
  agentTurns.clear()
  rows = [...AIPG_TURN, ...DASHBOARD_TURN]
  server = http.createServer((req, res) => {
    if (req.headers['x-hermes-session-token'] !== 'tok') {
      res.writeHead(401).end()
      return
    }
    if (!req.url?.startsWith('/api/sessions/s1/messages')) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ messages: [...rows].reverse() }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  access = { baseUrl: `http://127.0.0.1:${port}`, headers: { 'X-Hermes-Session-Token': 'tok' } }
})

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('grouping a transcript into turns', () => {
  it('waits for a turn whose model still has a tool to call', () => {
    expect(completeExchanges(DASHBOARD_TURN.slice(0, 3))).toEqual([])
    expect(completeExchanges(DASHBOARD_TURN)).toHaveLength(1)
    expect(
      completeExchanges([...DASHBOARD_TURN, { id: 7, role: 'user', content: 'more' }]),
    ).toEqual([expect.objectContaining({ ask: expect.objectContaining({ id: 3 }) })])
  })

  it("skips Hermes' hidden scaffolding", () => {
    const hidden = { id: 7, role: 'user', content: 'nudge', display_kind: 'hidden' }
    expect(completeExchanges([...DASHBOARD_TURN, hidden])).toHaveLength(1)
  })

  it('starts a session never mirrored past the prompts its record already holds', () => {
    expect(bootstrapWatermark([...AIPG_TURN, ...DASHBOARD_TURN], 1)).toBe(2)
    expect(bootstrapWatermark([...AIPG_TURN, ...DASHBOARD_TURN], 2)).toBe(6)
  })
})

describe('mirroring a Hermes session', () => {
  it('copies a dashboard turn into its AIPG Session and History, once', async () => {
    await mirrorHermesSession('s1', access)

    expect(appended).toHaveLength(1)
    const [ask, answer] = appended[0] as UIMessage[]
    expect(ask).toMatchObject({
      role: 'user',
      parts: [{ type: 'text', text: 'haiku about giraffes' }],
    })
    expect(answer.role).toBe('assistant')
    expect(answer.metadata).toMatchObject({ harness: 'hermes', harnessTurnId: 'hermes-s1-3' })
    const types = answer.parts.map((part) => part.type)
    expect(types).toContain('reasoning')
    expect(types.some((type) => type.includes('tool'))).toBe(true)
    expect(JSON.stringify(answer.parts)).toContain('Long neck reaches up')
    expect(settled).toEqual([
      {
        turn: expect.objectContaining({ sessionRef: 'ref1', prompt: 'haiku about giraffes' }),
        end: expect.objectContaining({ outcome: 'completed', reply: 'Long neck reaches up' }),
      },
    ])
    expect(watermarks.get('s1')).toBe(6)

    await mirrorHermesSession('s1', access)
    expect(appended).toHaveLength(1)
  })

  it("shows the media a dashboard turn's AIPG tool made, through Hermes' tool search", async () => {
    const full = {
      content: [{ type: 'text', text: 'Saved images/cheese.png' }],
      details: { items: [{ path: 'images/cheese.png' }] },
    }
    setDashboardToolNames('s1', ['media'])
    recordDashboardToolResult('s1', 'media', full)
    recordDashboardMedia('s1', ['/w/images/cheese.png'])
    rows = [
      ...AIPG_TURN,
      { id: 3, role: 'user', content: 'an image please' },
      {
        id: 4,
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'c1',
            function: {
              name: 'tool_call',
              arguments: JSON.stringify({
                calls: [{ name: 'mcp__aipg__media', arguments: { request: 'cheese' } }],
              }),
            },
          },
        ],
      },
      { id: 5, role: 'tool', tool_call_id: 'c1', tool_name: 'tool_call', content: '{"ok":1}' },
      { id: 6, role: 'assistant', content: 'Done.' },
    ]

    await mirrorHermesSession('s1', access)

    const answer = (appended[0] as UIMessage[])[1]
    const tool = answer.parts.find((part) => part.type === 'dynamic-tool') as
      { toolName: string; output: unknown } | undefined
    expect(tool).toMatchObject({ toolName: 'media', output: full })
    expect(settled).toEqual([
      {
        turn: expect.objectContaining({ mediaFiles: ['/w/images/cheese.png'] }),
        end: expect.anything(),
      },
    ])
  })

  it('leaves a session alone while an AIPG turn runs in it', async () => {
    agentTurns.set('s1', {})
    await mirrorHermesSession('s1', access)
    expect(appended).toHaveLength(0)
    expect(watermarks.has('s1')).toBe(false)
  })

  it("never copies back AIPG's own turn once it has moved the watermark", async () => {
    rows = [...AIPG_TURN]
    recordMessages.length = 0
    await markHermesSessionMirrored('s1', access)
    expect(watermarks.get('s1')).toBe(2)
    await mirrorHermesSession('s1', access)
    expect(appended).toHaveLength(0)
  })

  it('ignores Hermes sessions no AIPG Session owns', async () => {
    await mirrorHermesSession('someone-else', access)
    expect(appended).toHaveLength(0)
  })
})

// Regenerate and Delete rewind a Hermes session to just before the turn's prompt row.
describe("finding a turn's prompt row", () => {
  it('records the row an AIPG turn stored its prompt as', async () => {
    watermarks.set('s1', 2)
    rows = [...AIPG_TURN, ...DASHBOARD_TURN]
    await markHermesSessionMirrored('s1', access, { turnId: 't2', input: 'haiku about giraffes' })
    expect(await hermesTurnRow('s1', 't2')).toBe(3)
  })

  it("takes the prompt holding the turn's text over a scaffolding prompt before it", () => {
    const picked = turnAskRow(
      [
        { id: 7, role: 'user', content: '[System: continue]' },
        { id: 8, role: 'user', content: 'the real prompt' },
        { id: 9, role: 'user', content: 'hidden', display_kind: 'hidden' },
      ],
      'the real prompt',
    )
    expect(picked?.id).toBe(8)
  })

  it("reads a mirrored dashboard turn's row from its turn id", async () => {
    expect(await hermesTurnRow('s1', 'hermes-s1-3')).toBe(3)
    expect(await hermesTurnRow('s1', 'some-aipg-turn')).toBeUndefined()
  })
})
