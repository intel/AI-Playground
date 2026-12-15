import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { appLoggerInstance } from '../../observability/logger.ts'
import type { HermesApiAccess } from '../../adapters/backends/hermesBackendService.ts'
import {
  appendAgentSessionMessages,
  readAgentSessionRecord,
} from '../../persist/agentSessionFiles.ts'
import {
  readHermesTurnRow,
  readHermesWatermark,
  writeHermesTurnRow,
  writeHermesWatermark,
} from '../../persist/hermesMirrorFile.ts'
import { trackAgentTurnInSession } from '../../session/sessionAgentTurns.ts'
import { agentTurns } from '../piAgentState.ts'
import { createHermesStreamTranslator, type HermesRunEvent } from './hermesStreamTranslate.ts'
import { dashboardTurnExtras, type DashboardTurnExtras } from './hermesDashboardResults.ts'
import { dashboardTurnSummary, writeTurnSummary } from '../turnSummary.ts'

// Hermes keeps the turns typed in its dashboard in the same session AIPG runs, so the model
// already remembers them; this copies them into the AIPG Session that owns that session.

const LOG_SOURCE = 'hermes-agent'
const PAGE = 200
const MAX_PAGES = 10
const PREVIEW_CHARS = 2000

/** One row of `GET /api/sessions/{id}/messages`, from the dashboard or the gateway. */
export type TranscriptRow = {
  id: number
  role: string
  content?: unknown
  display_content?: unknown
  display_kind?: string | null
  tool_calls?: unknown
  tool_call_id?: string | null
  tool_name?: string | null
  reasoning?: string | null
  reasoning_content?: string | null
}

export type Exchange = { ask: TranscriptRow; rows: TranscriptRow[] }

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : '',
    )
    .filter(Boolean)
    .join('\n')
}

const shown = (row: TranscriptRow) => row.display_kind !== 'hidden' && row.role !== 'system'
const promptOf = (row: TranscriptRow) => textOf(row.display_content) || textOf(row.content)

type ToolCall = { id?: string; function?: { name?: string; arguments?: unknown } }

function toolCallsOf(row: TranscriptRow): ToolCall[] {
  return Array.isArray(row.tool_calls) ? (row.tool_calls as ToolCall[]) : []
}

const parsed = (value: unknown): unknown => {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

/**
 * The tool a call really ran: with tool search on, Hermes reaches a deferred tool through
 * `tool_call`, which names it inside its arguments.
 */
export function calledTool(call: ToolCall): { name: string; args: unknown } {
  const name = call.function?.name ?? 'tool'
  const args = call.function?.arguments
  if (name !== 'tool_call') return { name, args }
  const calls = (parsed(args) as { calls?: unknown } | undefined)?.calls
  const inner =
    Array.isArray(calls) && calls.length === 1 ? (calls[0] as ToolCall['function']) : null
  return inner?.name
    ? { name: inner.name, args: (inner as { arguments?: unknown }).arguments }
    : { name, args }
}

const MCP_PREFIX = 'mcp__aipg__'

/** A turn has ended once its model replied without asking for a tool. */
function settled(rows: TranscriptRow[]): boolean {
  const last = rows.at(-1)
  return last?.role === 'assistant' && toolCallsOf(last).length === 0
}

/** Rows grouped per user prompt; the last group only once its turn has ended. */
export function completeExchanges(rows: TranscriptRow[]): Exchange[] {
  const exchanges: Exchange[] = []
  for (const row of [...rows].sort((a, b) => a.id - b.id).filter(shown)) {
    if (row.role === 'user') exchanges.push({ ask: row, rows: [] })
    else exchanges.at(-1)?.rows.push(row)
  }
  const last = exchanges.at(-1)
  if (last && !settled(last.rows)) exchanges.pop()
  return exchanges
}

const clip = (text: string) =>
  text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text

/** The Runs API events this exchange would have streamed, for the live turn translator. */
export function exchangeEvents(exchange: Exchange): HermesRunEvent[] {
  const events: HermesRunEvent[] = []
  let output = ''
  for (const row of exchange.rows) {
    if (row.role === 'assistant') {
      const reasoning = row.reasoning_content || row.reasoning || ''
      if (reasoning) events.push({ event: 'reasoning.delta', delta: reasoning })
      const text = textOf(row.content)
      if (text) {
        events.push({ event: 'message.delta', delta: text })
        output = text
      }
      for (const call of toolCallsOf(row)) {
        const { name, args } = calledTool(call)
        events.push({
          event: 'tool.started',
          tool: name,
          ...(call.id ? { tool_call_id: call.id } : {}),
          ...(args
            ? { preview: clip(typeof args === 'string' ? args : JSON.stringify(args)) }
            : {}),
        })
      }
    } else if (row.role === 'tool') {
      events.push({
        event: 'tool.completed',
        // The translator keeps the name it was started with; this is only its fallback.
        tool: row.tool_name ?? '',
        ...(row.tool_call_id ? { tool_call_id: row.tool_call_id } : {}),
        preview: clip(textOf(row.content)),
      })
    }
  }
  events.push({ event: 'run.completed', output })
  return events
}

const usedAipgTools = (exchange: Exchange) =>
  exchange.rows.some((row) =>
    toolCallsOf(row).some((call) => calledTool(call).name.toLowerCase().startsWith(MCP_PREFIX)),
  )

export const mirroredTurnId = (sessionId: string, ask: TranscriptRow) =>
  `hermes-${sessionId}-${ask.id}`

/** The asking and answering messages, built the way a live Hermes turn's chunks build them. */
export async function exchangeMessages(
  exchange: Exchange,
  turnId: string,
  extras?: Pick<DashboardTurnExtras, 'toolNames' | 'takeResult'>,
): Promise<{ messages: UIMessage[]; prompt: string; reply: string }> {
  const chunks: UIMessageChunk[] = []
  const translator = createHermesStreamTranslator({
    emit: (chunk) => chunks.push(chunk as UIMessageChunk),
    turnId,
    ...(extras ? { aipgToolNames: extras.toolNames, takeAipgResult: extras.takeResult } : {}),
  })
  const events = exchangeEvents(exchange)
  for (const event of events) translator.handle(event)
  translator.finish()
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
  let answer: UIMessage | undefined
  for await (const message of readUIMessageStream({ stream })) answer = message
  const prompt = promptOf(exchange.ask)
  const ask: UIMessage = {
    id: `${turnId}-ask`,
    role: 'user',
    parts: [{ type: 'text', text: prompt }],
  }
  const reply = String(events.at(-1)?.output ?? '')
  return { messages: answer ? [ask, answer] : [ask], prompt, reply }
}

/** Rows above `after`, newest pages first, so a long session costs only its new tail. */
async function readRows(
  access: HermesApiAccess,
  sessionId: string,
  after: number | undefined,
): Promise<TranscriptRow[] | null> {
  const rows: TranscriptRow[] = []
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      order: 'latest',
      limit: String(PAGE),
      offset: String(page * PAGE),
      include_compacted: 'true',
      inline_images: 'false',
    })
    const response = await fetch(
      `${access.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/messages?${query}`,
      { headers: access.headers, signal: AbortSignal.timeout(10_000) },
    )
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`transcript read failed (${response.status})`)
    const body = (await response.json()) as { messages?: unknown; data?: unknown }
    const batch = (Array.isArray(body.messages) ? body.messages : body.data) as
      TranscriptRow[] | undefined
    const valid = (batch ?? []).filter((row) => Number.isInteger(row?.id))
    rows.push(...valid.filter((row) => after === undefined || row.id > after))
    if (valid.length < PAGE || (after !== undefined && valid.some((row) => row.id <= after))) break
  }
  return rows
}

/**
 * Where mirroring starts for a session never mirrored before (it predates this): past as many
 * prompts as its AIPG record already holds, which are AIPG's own turns.
 */
export function bootstrapWatermark(rows: TranscriptRow[], promptsInRecord: number): number {
  const asks = rows.filter((row) => row.role === 'user' && shown(row)).sort((a, b) => a.id - b.id)
  const tip = rows.reduce((max, row) => Math.max(max, row.id), 0)
  return promptsInRecord >= asks.length ? tip : asks[promptsInRecord].id - 1
}

const promptCount = (messages: unknown[]) =>
  messages.filter((message) => (message as { role?: unknown } | null)?.role === 'user').length

const inFlight = new Map<string, Promise<void>>()

/** Copies the dashboard turns of one Hermes harness session that its AIPG Session lacks. */
export function mirrorHermesSession(sessionId: string, access: HermesApiAccess): Promise<void> {
  const previous = inFlight.get(sessionId) ?? Promise.resolve()
  const next = previous
    .then(() => mirrorNow(sessionId, access))
    .catch((error: unknown) => {
      appLoggerInstance.warn(`mirroring Hermes session ${sessionId} failed: ${error}`, LOG_SOURCE)
    })
  inFlight.set(sessionId, next)
  void next.finally(() => {
    if (inFlight.get(sessionId) === next) inFlight.delete(sessionId)
  })
  return next
}

async function mirrorNow(sessionId: string, access: HermesApiAccess): Promise<void> {
  // An AIPG turn's own rows land in the same transcript; its end moves the watermark past them.
  if (agentTurns.has(sessionId)) return
  const record = await readAgentSessionRecord(sessionId)
  if (!record) return
  let watermark = await readHermesWatermark(sessionId)
  const rows = await readRows(access, sessionId, watermark)
  if (!rows) return
  if (watermark === undefined) {
    watermark = bootstrapWatermark(rows, promptCount(record.messages))
    await writeHermesWatermark(sessionId, watermark)
  }
  const fresh = rows.filter((row) => row.id > watermark!)
  const extras = dashboardTurnExtras(sessionId)
  for (const exchange of completeExchanges(fresh)) {
    if (agentTurns.has(sessionId)) return
    const turnId = mirroredTurnId(sessionId, exchange.ask)
    const { messages, prompt, reply } = await exchangeMessages(exchange, turnId, extras)
    await appendAgentSessionMessages(sessionId, messages)
    const mediaFiles = usedAipgTools(exchange) ? extras.takeMedia() : []
    if (record.sessionRef) {
      await trackAgentTurnInSession({
        sessionRef: record.sessionRef,
        presetName: record.presetName ?? '',
        workspaceDir: record.workspaceDir,
        prompt,
        harnessSessionId: sessionId,
        harness: 'hermes',
        turnId,
        ...(mediaFiles.length > 0 ? { mediaFiles } : {}),
      }).settle({ sessionId, turnId, outcome: 'completed', reply })
    }
    writeTurnSummary(
      dashboardTurnSummary({
        ...(record.sessionRef ? { sessionRef: record.sessionRef } : {}),
        harnessSessionId: sessionId,
        turnId,
        ...(record.presetName ? { preset: record.presetName } : {}),
        endedAt: new Date(),
      }),
    )
    const last = exchange.rows.at(-1) ?? exchange.ask
    await writeHermesWatermark(sessionId, last.id)
  }
}

/**
 * The row a turn's prompt was stored as, among the rows it added: the one holding the text it
 * sent, else its first prompt (Hermes may add scaffolding prompts of its own after it).
 */
export function turnAskRow(rows: TranscriptRow[], input: string): TranscriptRow | undefined {
  const asks = rows.filter((row) => row.role === 'user' && shown(row)).sort((a, b) => a.id - b.id)
  return asks.find((row) => promptOf(row).trim() === input.trim()) ?? asks[0]
}

/**
 * After an AIPG turn: everything in the transcript so far is in its Session already, and the
 * turn's prompt row is recorded so the turn can be rewound.
 */
export async function markHermesSessionMirrored(
  sessionId: string,
  access: HermesApiAccess,
  turn?: { turnId: string; input: string },
): Promise<void> {
  try {
    const watermark = await readHermesWatermark(sessionId)
    const rows = await readRows(access, sessionId, watermark)
    const ask = turn && rows ? turnAskRow(rows, turn.input) : undefined
    if (turn && ask) await writeHermesTurnRow(sessionId, turn.turnId, ask.id)
    const tip = rows?.reduce((max, row) => Math.max(max, row.id), 0) ?? 0
    if (tip > 0) await writeHermesWatermark(sessionId, tip)
  } catch (error) {
    appLoggerInstance.warn(`Hermes watermark for ${sessionId} not moved: ${error}`, LOG_SOURCE)
  }
}

/** The prompt row of a turn: recorded after it ran, or named in a mirrored turn's id. */
export async function hermesTurnRow(
  sessionId: string,
  turnId: string,
): Promise<number | undefined> {
  const recorded = await readHermesTurnRow(sessionId, turnId)
  if (recorded !== undefined) return recorded
  const prefix = `hermes-${sessionId}-`
  const id = turnId.startsWith(prefix) ? Number(turnId.slice(prefix.length)) : NaN
  return Number.isInteger(id) ? id : undefined
}

/** Hermes' recently active sessions with a cheap change stamp; empty when it cannot be read. */
export async function recentHermesSessions(
  access: HermesApiAccess,
): Promise<{ id: string; rootId?: string; stamp: string }[]> {
  try {
    const response = await fetch(`${access.baseUrl}/api/sessions?limit=20&order=recent`, {
      headers: access.headers,
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return []
    const body = (await response.json()) as { sessions?: unknown; data?: unknown }
    const list = (Array.isArray(body.sessions) ? body.sessions : body.data) as
      Record<string, unknown>[] | undefined
    return (list ?? []).flatMap((session) => {
      const id = typeof session.id === 'string' ? session.id : ''
      if (!id) return []
      // A compression rotation continues onto a fresh id; AIPG knows the session by its root.
      const root = session._lineage_root_id
      return [
        {
          id,
          ...(typeof root === 'string' && root && root !== id ? { rootId: root } : {}),
          stamp: `${session.last_active ?? ''}:${session.message_count ?? ''}`,
        },
      ]
    })
  } catch {
    return []
  }
}
