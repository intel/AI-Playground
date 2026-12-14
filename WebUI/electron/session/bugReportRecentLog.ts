import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import {
  TURN_SUMMARY_SOURCE,
  parseTurnSummary,
  parseTurnSummaryLine,
  type TurnSummary,
} from '../agent/turnSummary'
import type { RecentLogEntry, RecentLogSnapshot } from '../observability/recentLogBuffer'
import { insideTurnWindows, type TurnWindow } from './bugReportTurnWindows'

export const RECENT_LOG_NAME = 'app-recent.log'

export type SessionTurnRef = { sessionId: string; harnessSessionIds: ReadonlySet<string> }

const isSummary = (summary: TurnSummary | null): summary is TurnSummary => summary !== null

export async function turnSummariesInAppLogFile(filePath: string): Promise<TurnSummary[]> {
  const summaries: TurnSummary[] = []
  const stream = createReadStream(filePath, { encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      const summary = parseTurnSummaryLine(line)
      if (summary) summaries.push(summary)
    }
  } catch {
    // A file locked or rotated partway through still gives the lines read before.
    return summaries
  } finally {
    stream.destroy()
  }
  return summaries
}

export function turnSummariesInRecentLog(entries: RecentLogEntry[]): TurnSummary[] {
  return entries
    .filter((entry) => entry.source === TURN_SUMMARY_SOURCE)
    .map((entry) => parseTurnSummary(entry.message))
    .filter(isSummary)
}

export function sessionTurnSummaries(
  summaries: TurnSummary[],
  session: SessionTurnRef,
): TurnSummary[] {
  return summaries.filter(
    (summary) =>
      summary.sessionRef === session.sessionId ||
      session.harnessSessionIds.has(summary.harnessSessionId),
  )
}

export function sessionTurnSummaryWindows(
  summaries: TurnSummary[],
  session: SessionTurnRef,
): TurnWindow[] {
  const windows: TurnWindow[] = []
  for (const summary of sessionTurnSummaries(summaries, session)) {
    if (!summary.startedAt) continue
    const startMs = Date.parse(summary.startedAt)
    const endMs = Date.parse(summary.endedAt)
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) continue
    windows.push({ startMs, endMs })
  }
  return windows.sort((a, b) => a.startMs - b.startMs)
}

export type RecentAppLog = { text: string | null; manifest: string[] }

export function recentAppLog(snapshot: RecentLogSnapshot, windows: TurnWindow[]): RecentAppLog {
  const { entries, dropped } = snapshot
  const kept = entries.filter((entry) => insideTurnWindows(windows, Date.parse(entry.time)))
  const manifest = [
    '',
    'Recent app log',
    '--------------',
    `${RECENT_LOG_NAME} covers only the app run this report was made in, from memory: info, warn and`,
    'error lines, and debug lines only when debug logging was on.',
    entries.length > 0
      ? `Its first buffered line is from ${entries[0].time}; the buffer ${
          dropped ? 'had already dropped' : 'had not dropped'
        } older lines.`
      : 'Nothing was buffered in this run.',
  ]
  if (kept.length === 0) {
    manifest.push(
      `No buffered line falls inside the Session's turn windows; ${RECENT_LOG_NAME} not written.`,
    )
    return { text: null, manifest }
  }
  manifest.push(`${RECENT_LOG_NAME}  ${kept.length} of ${entries.length} buffered lines kept`)
  const text = kept
    .map((entry) => `${entry.time}|${entry.level}|${entry.source}|${entry.message}\n`)
    .join('')
  return { text, manifest }
}
