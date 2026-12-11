import fs from 'node:fs/promises'
import path from 'node:path'
import { cappedLogBudget, tailOf, type LogBudget } from './bugReportLogBudget'
import { textLines, type TextMapper } from './bugReportText'
import {
  inRecordOrder,
  insideTurnWindows,
  localTimeToEpochMs,
  zoneKnown,
  mergeTurnWindows,
  type LocalClock,
  type TurnWindow,
} from './bugReportTurnWindows'

export type HermesLogRecord = {
  localTime: string
  level: string
  sessionTag?: string
  logger: string
  text: string
  raw: string
}

const RECORD_LINE =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}) ([A-Z]+) (?:\[([^\]\s]+)\] )?([A-Za-z_][\w.-]*): ?(.*)$/

export function parseHermesLog(text: string): HermesLogRecord[] {
  const records: HermesLogRecord[] = []
  for (const line of textLines(text)) {
    const match = RECORD_LINE.exec(line)
    if (match) {
      const [, localTime, level, sessionTag, logger, message] = match
      records.push({
        localTime,
        level,
        ...(sessionTag ? { sessionTag } : {}),
        logger,
        text: message,
        raw: line,
      })
      continue
    }
    const previous = records.at(-1)
    if (!previous) continue
    previous.text += `\n${line}`
    previous.raw += `\n${line}`
  }
  return records
}

function isTurnStart(record: HermesLogRecord): boolean {
  return record.logger === 'agent.turn_context' && record.text.startsWith('conversation turn:')
}

function isTurnEnd(record: HermesLogRecord): boolean {
  return record.logger === 'agent.conversation_loop' && record.text.startsWith('Turn ended')
}

function isGatewayStart(record: HermesLogRecord): boolean {
  return record.logger === 'gateway.run' && record.text.startsWith('Starting Hermes Gateway')
}

// A turn with no end line (a killed gateway, a turn still running) ends at its own last line.
export function hermesTurnWindows(
  records: HermesLogRecord[],
  ids: ReadonlySet<string>,
  clock: LocalClock,
): TurnWindow[] {
  const windows: TurnWindow[] = []
  const open = new Map<string, { startMs: number; lastMs: number }>()
  const closeAll = () => {
    for (const turn of open.values()) windows.push({ startMs: turn.startMs, endMs: turn.lastMs })
    open.clear()
  }
  const epochMs = inRecordOrder(clock)
  for (const record of records) {
    if (isGatewayStart(record)) closeAll()
    const tag = record.sessionTag
    if (!tag || !ids.has(tag)) continue
    const timeMs = epochMs(record.localTime)
    const turn = open.get(tag)
    if (isTurnStart(record)) {
      if (turn) windows.push({ startMs: turn.startMs, endMs: timeMs })
      open.set(tag, { startMs: timeMs, lastMs: timeMs })
    } else if (turn && isTurnEnd(record)) {
      windows.push({ startMs: turn.startMs, endMs: timeMs })
      open.delete(tag)
    } else if (turn) {
      turn.lastMs = timeMs
    }
  }
  closeAll()
  return windows.sort((a, b) => a.startMs - b.startMs)
}

export type HermesSelection = {
  ids: ReadonlySet<string>
  windows: TurnWindow[]
  clock: LocalClock
}

const RESPONSE_READY_CHAT = /^response ready:.*\bchat=(\S+)/

function sessionOf(record: HermesLogRecord): string | undefined {
  if (record.sessionTag) return record.sessionTag
  if (record.logger !== 'gateway.run') return undefined
  return RESPONSE_READY_CHAT.exec(record.text)?.[1]
}

function isStartupNoise(record: HermesLogRecord): boolean {
  if (record.logger === 'hermes_cli.plugins' || record.logger === 'hermes.security_audit') {
    return true
  }
  return record.logger === 'tools.registry' && record.text.startsWith('check_fn ')
}

export function selectHermesAgentRecords(
  records: HermesLogRecord[],
  selection: HermesSelection,
): HermesLogRecord[] {
  return records.filter((record) => {
    const session = sessionOf(record)
    if (session) return selection.ids.has(session)
    if (isStartupNoise(record)) return false
    return insideTurnWindows(
      selection.windows,
      localTimeToEpochMs(record.localTime, selection.clock),
    )
  })
}

export function hermesLogText(records: { raw: string }[]): string {
  return records.length === 0 ? '' : `${records.map((record) => record.raw).join('\n')}\n`
}

export function cutHermesLocalLog(text: string, windows: TurnWindow[], clock: LocalClock): string {
  return hermesLogText(
    parseHermesLog(text).filter((record) =>
      insideTurnWindows(windows, localTimeToEpochMs(record.localTime, clock)),
    ),
  )
}

const UTC_STAMP = /^(?:\[[^\]]*\] )?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/

export function cutHermesUtcLog(text: string, windows: TurnWindow[]): string {
  const entries: { timeMs: number; raw: string }[] = []
  for (const line of textLines(text)) {
    const stamp = UTC_STAMP.exec(line)?.[1]
    const previous = entries.at(-1)
    if (stamp) entries.push({ timeMs: Date.parse(stamp), raw: line })
    else if (previous) previous.raw += `\n${line}`
  }
  return hermesLogText(entries.filter((entry) => insideTurnWindows(windows, entry.timeMs)))
}

export type HermesHarnessSession = { id: string; createdAt: number }

export type HermesLogInput = {
  hermesHome: string | null | undefined
  harnessSessions: HermesHarnessSession[]
  utcOffsetMinutes: number
  timeZone?: string
  budget: LogBudget
  scrubHome: TextMapper
  /** The Session's Turn Summary windows, unpadded; joined with the Hermes turn spans. */
  turnSummaryWindows?: TurnWindow[]
}

export type HermesLogEntry = { name: string; data: Buffer }

export type HermesLogs = {
  entries: HermesLogEntry[]
  manifest: string[]
  /** Turn Summary windows joined with the Hermes turn spans, padded and merged. */
  windows: TurnWindow[]
}

export const HERMES_LOG_CAP_BYTES = 8 * 1024 * 1024

const AGENT_LOG = 'agent.log'
const GUI_LOG = 'gui.log'
const CRASH_LOG = 'tui_gateway_crash.log'
const AGENT_LOG_FILE = /^agent\.log(?:\.(\d+))?$/

type CutLog = { name: string; text: string; linesRead: number }

function lineCount(text: string): number {
  return textLines(text).length
}

function formatUtcOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+'
  const absolute = Math.abs(minutes)
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0')
  return `UTC${sign}${hours}:${String(absolute % 60).padStart(2, '0')}`
}

function clockLines(clock: LocalClock): string[] {
  const offset = formatUtcOffset(clock.utcOffsetMinutes)
  return clock.timeZone && zoneKnown(clock.timeZone)
    ? [
        `They were read in the reporter's time zone (${clock.timeZone}), each at its own date's`,
        `offset; at report time that offset was ${offset}.`,
      ]
    : [
        `They were read with the reporter's offset at report time, ${offset}; a daylight saving`,
        'change inside the Session shifts them by an hour.',
      ]
}

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function agentLogNamesNewestFirst(logDirectory: string): Promise<string[] | null> {
  let names: string[]
  try {
    names = await fs.readdir(logDirectory)
  } catch {
    return null
  }
  return names
    .map((name) => ({ name, match: AGENT_LOG_FILE.exec(name) }))
    .filter((file) => file.match)
    .sort((a, b) => Number(a.match![1] ?? 0) - Number(b.match![1] ?? 0))
    .map((file) => file.name)
}

function emptyHermesLogs(reason: string, windows: TurnWindow[]): HermesLogs {
  return { entries: [], manifest: ['', 'Hermes', '------', reason], windows }
}

function retentionLine(
  records: HermesLogRecord[],
  hasBackups: boolean,
  harnessSessions: HermesHarnessSession[],
  clock: LocalClock,
): string {
  const firstTurnMs = Math.min(...harnessSessions.map((session) => session.createdAt))
  const oldest = records[0]
  const oldestMs = oldest ? localTimeToEpochMs(oldest.localTime, clock) : Infinity
  if (oldestMs <= firstTurnMs) return "The Session's first Hermes turn is within the retained log."
  if (hasBackups) {
    return `The Session's first Hermes turn (${new Date(firstTurnMs).toISOString()}) is older than the oldest retained line; earlier turns rotated out.`
  }
  return "Hermes' log starts after this Session's first Hermes turn; earlier lines are not available."
}

function spendBudget(cuts: CutLog[], budget: LogBudget, scrubHome: TextMapper) {
  const entries: HermesLogEntry[] = []
  const lines: string[] = []
  for (const cut of cuts) {
    const data = Buffer.from(scrubHome(cut.text), 'utf8')
    const kept = `${cut.name}  ${lineCount(cut.text)} of ${cut.linesRead} lines kept`
    if (data.length === 0) {
      lines.push(`${kept} (not written)`)
      continue
    }
    const allotment = budget.take(data.length)
    const written = tailOf(data, allotment)
    if (written) entries.push({ name: cut.name, data: written })
    if (allotment.kind === 'included') lines.push(`${kept} (${data.length} bytes)`)
    else if (allotment.kind === 'truncated') {
      lines.push(`${kept}, truncated to ${allotment.kept} of ${data.length} bytes (tail kept)`)
    } else lines.push(`${kept}, dropped (does not fit the budget)`)
  }
  return { entries, lines }
}

export async function collectHermesLogs(input: HermesLogInput): Promise<HermesLogs> {
  const summaryWindows = input.turnSummaryWindows ?? []
  const onlySummaries = mergeTurnWindows(summaryWindows)
  if (!input.hermesHome) {
    return emptyHermesLogs('Hermes is not installed; no Hermes log included.', onlySummaries)
  }
  if (input.harnessSessions.length === 0) {
    return emptyHermesLogs(
      'This Session has no Hermes turns; no Hermes log included.',
      onlySummaries,
    )
  }
  const logDirectory = path.join(input.hermesHome, 'logs')
  const agentNames = await agentLogNamesNewestFirst(logDirectory)
  if (agentNames === null) {
    return emptyHermesLogs('Hermes has no log directory; no Hermes log included.', onlySummaries)
  }

  const agentTexts: string[] = []
  for (const name of [...agentNames].reverse()) {
    agentTexts.push((await readOptional(path.join(logDirectory, name))) ?? '')
  }
  const agentText = agentTexts.map((text) => text.replace(/\r?\n$/, '')).join('\n')
  const records = parseHermesLog(agentText)
  const ids = new Set(input.harnessSessions.map((session) => session.id))
  const clock: LocalClock = { timeZone: input.timeZone, utcOffsetMinutes: input.utcOffsetMinutes }
  const windows = mergeTurnWindows([...summaryWindows, ...hermesTurnWindows(records, ids, clock)])
  const selected = selectHermesAgentRecords(records, { ids, windows, clock })

  const read = [...agentNames]
  const cuts: CutLog[] = [
    { name: AGENT_LOG, text: hermesLogText(selected), linesRead: lineCount(agentText) },
  ]
  const gui = await readOptional(path.join(logDirectory, GUI_LOG))
  if (gui !== null) {
    read.push(GUI_LOG)
    cuts.push({
      name: GUI_LOG,
      text: cutHermesLocalLog(gui, windows, clock),
      linesRead: lineCount(gui),
    })
  }
  const crash = await readOptional(path.join(logDirectory, CRASH_LOG))
  if (crash !== null) {
    read.push(CRASH_LOG)
    cuts.push({
      name: CRASH_LOG,
      text: cutHermesUtcLog(crash, windows),
      linesRead: lineCount(crash),
    })
  }

  const budget = cappedLogBudget(input.budget, HERMES_LOG_CAP_BYTES)
  const spent = spendBudget(cuts, budget, input.scrubHome)
  return {
    entries: spent.entries,
    windows,
    manifest: [
      '',
      'Hermes',
      '------',
      `Harness Sessions: ${[...ids].sort().join(', ')}`,
      `Times in ${AGENT_LOG} and ${GUI_LOG} are the reporter's local time with no offset written.`,
      ...clockLines(clock),
      `${CRASH_LOG} is UTC.`,
      `Read: ${read.join(', ') || 'nothing'}`,
      ...spent.lines,
      retentionLine(records, agentNames.length > 1, input.harnessSessions, clock),
    ],
  }
}
