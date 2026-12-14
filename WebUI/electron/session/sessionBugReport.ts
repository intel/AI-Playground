import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'
import type { AgentSessionRecordWire } from '@/types/agentSessionIpc'
import type { SessionFile } from '@/types/sessionIpc'
import { readAgentSessionRecord } from '../persist/agentSessionFiles'
import type { TurnSummary } from '../agent/turnSummary'
import { sessionTurnOf, sessionTurnStartedAt } from './sessionTurns'
import { readHistoryFile, readSessionFile, readSessionFileText } from '../persist/sessionFiles'
import { fallbackLogDirectory, listAppLogFiles, type AppLogFile } from '../observability/logger'
import type { RecentLogSnapshot } from '../observability/recentLogBuffer'
import { stripInlineMedia } from './bugReportInlineMedia'
import { homeScrubber, type TextMapper } from './bugReportText'
import {
  collectSessionHermesTranscripts,
  HERMES_TRANSCRIPT_DIR,
  hermesTranscriptReadme,
  type HermesCliRunner,
  type HermesTranscripts,
} from './bugReportHermesTranscript'
import {
  collectHermesLogs,
  HERMES_LOG_CAP_BYTES,
  type HermesHarnessSession,
} from './bugReportHermesLog'
import type { TurnWindow } from './bugReportTurnWindows'
import { createLogBudget, tailOf, type Allotment, type LogBudget } from './bugReportLogBudget'
import {
  RECENT_LOG_NAME,
  recentAppLog,
  type RecentAppLog,
  sessionTurnSummaries,
  sessionTurnSummaryWindows,
  turnSummariesInAppLogFile,
  turnSummariesInRecentLog,
} from './bugReportRecentLog'
import {
  HERMES_CONFIG_ENTRY,
  hermesEnvironmentNames,
  readHermesConfigEntry,
  type HermesConfigEntry,
  type HermesEnvironmentNames,
  type HermesReportSource,
} from './bugReportHermesConfig'

export type BugReportEnvironmentSnapshot = {
  app: { version: string; commit: string }
  platform: string
  arch: string
  osRelease: string
  timeZone: string
  utcOffsetMinutes: number
  hardwareMode: string
  device: { id: string; name: string } | null
  backendVersions: Record<string, string>
  selectedModelIds: string[]
}

export type BugReportEnvironment = BugReportEnvironmentSnapshot & {
  presets: string[]
  hermes?: HermesEnvironmentNames
}

export type BugReportDeps = {
  now: () => Date
  logDirectory: string
  fallbackLogDirectory?: string
  comfyuiLogPath?: string | null
  environment?: BugReportEnvironmentSnapshot
  hermes?: BugReportHermes | null
  recentLog?: RecentLogSnapshot
}

export type BugReportHermes = HermesReportSource & { cli: HermesCliRunner }

export type BugReportArchive = {
  path: string
  entries: string[]
  title: string
}

const README_ENTRY = 'README.txt'
const ENVIRONMENT_ENTRY = 'environment.json'
const SESSION_ENTRY = 'session/session.json'
const HISTORY_ENTRY = 'session/session-history.jsonl'
const HARNESS_DIR = 'session/harness'
const LOGS_DIR = 'logs'
const HERMES_LOGS_DIR = 'logs/hermes'
const MANIFEST_ENTRY = 'logs/manifest.txt'

const MAX_TITLE_LENGTH = 80
export const BUG_REPORT_LOG_BUDGET_BYTES = 25 * 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
const PATH_PLACEHOLDER = '<path>'

type FoundLog = { name: string; size: number; path: string }
type LogDay = { day: string; log: null } | { day: string; log: FoundLog; allotment: Allotment }

type ComfyLog =
  | (FoundLog & { kind: 'found'; allotment: Allotment })
  | { kind: 'absent'; name: string; reason: string }

type ZipEntry = { entry: string; data: Buffer }

type HarnessRecords = {
  entries: ZipEntry[]
  included: string[]
  missing: string[]
  hermes: HermesHarnessSession[]
}

const EMPTY_ENVIRONMENT: BugReportEnvironmentSnapshot = {
  app: { version: '', commit: '' },
  platform: '',
  arch: '',
  osRelease: '',
  timeZone: '',
  utcOffsetMinutes: 0,
  hardwareMode: '',
  device: null,
  backendVersions: {},
  selectedModelIds: [],
}

function pathFree(value: string): string {
  if (!value) return value
  const home = os.homedir()
  const looksLikeTildePath = /(^|[\s"'([{])~(?=[\\/]|$)/.test(value)
  const looksLikeAbsolutePath = /^([A-Za-z]:)?[\\/]/.test(value)
  if ((home && value.includes(home)) || looksLikeTildePath || looksLikeAbsolutePath) {
    return PATH_PLACEHOLDER
  }
  return value
}

function environmentFor(
  file: SessionFile,
  snapshot: BugReportEnvironmentSnapshot | undefined,
  hermes: HermesReportSource | null | undefined,
): BugReportEnvironment {
  const source = snapshot ?? EMPTY_ENVIRONMENT
  const backendVersions: Record<string, string> = {}
  for (const [backend, version] of Object.entries(source.backendVersions)) {
    backendVersions[pathFree(backend)] = pathFree(version)
  }
  return {
    app: {
      version: pathFree(source.app.version),
      commit: pathFree(source.app.commit),
    },
    platform: pathFree(source.platform),
    arch: pathFree(source.arch),
    osRelease: pathFree(source.osRelease),
    timeZone: pathFree(source.timeZone),
    utcOffsetMinutes: source.utcOffsetMinutes,
    hardwareMode: pathFree(source.hardwareMode),
    device: source.device
      ? { id: pathFree(source.device.id), name: pathFree(source.device.name) }
      : null,
    backendVersions,
    selectedModelIds: source.selectedModelIds.map(pathFree),
    presets: file.presetsUsed.map(pathFree),
    ...(hermes ? { hermes: hermesEnvironmentNames(hermes.env) } : {}),
  }
}

function harnessIds(file: SessionFile): string[] {
  return [
    ...new Set([
      ...Object.values(file.harnessSessions),
      ...file.retiredHarnessSessions,
      ...file.taskRunHarnessSessions,
    ]),
  ]
    .filter((id) => id.length > 0)
    .sort()
}

// Records rarely carry `settings.harness`, and a turn that died early saved no stamped reply.
function hermesHarnessIds(file: SessionFile, summaries: TurnSummary[]): Set<string> {
  const ids = new Set(
    summaries.flatMap((summary) =>
      summary.harness === 'hermes' ? [summary.harnessSessionId] : [],
    ),
  )
  const running = sessionTurnOf(file.id)
  if (running?.harness === 'hermes' && running.harnessSessionId) ids.add(running.harnessSessionId)
  const assistant = file.harnessSessions[HARNESS_CHAT_PRESET]
  if (file.assistantHarness === 'hermes' && assistant) ids.add(assistant)
  return ids
}

function ranOnHermes(record: AgentSessionRecordWire, hermesIds: ReadonlySet<string>): boolean {
  return (
    hermesIds.has(record.id) ||
    record.settings?.harness === 'hermes' ||
    record.messages.some(
      (message) =>
        (message as { metadata?: { harness?: unknown } } | null)?.metadata?.harness === 'hermes',
    )
  )
}

async function collectHarnessRecords(
  file: SessionFile,
  summaries: TurnSummary[],
): Promise<HarnessRecords> {
  const hermesIds = hermesHarnessIds(file, summaries)
  const entries: ZipEntry[] = []
  const included: string[] = []
  const missing: string[] = []
  const hermes: HermesHarnessSession[] = []
  for (const id of harnessIds(file)) {
    const record = await readAgentSessionRecord(id)
    if (!record) {
      missing.push(id)
      continue
    }
    included.push(id)
    if (ranOnHermes(record, hermesIds)) hermes.push({ id, createdAt: record.createdAt })
    entries.push({
      entry: `${HARNESS_DIR}/${id}.json`,
      data: Buffer.from(`${JSON.stringify(stripInlineMedia(record), null, 2)}\n`, 'utf8'),
    })
  }
  return { entries, included, missing, hermes }
}

export function sanitizeBugReportTitle(title: string): string {
  const sanitised = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-]+/, '')
    .slice(0, MAX_TITLE_LENGTH)
    .replace(/[.\-]+$/, '')
  return sanitised || 'session'
}

export function bugReportFileName(title: string, now: Date): string {
  return `bug-report-${sanitizeBugReportTitle(title)}-${now.toISOString().slice(0, 10)}.zip`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function daysBetween(startDay: string, endDay: string): string[] {
  const days: string[] = []
  const end = Date.parse(`${endDay}T00:00:00.000Z`)
  for (let time = Date.parse(`${startDay}T00:00:00.000Z`); time <= end; time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10))
  }
  return days
}

function chooseAppLogs(deps: BugReportDeps): AppLogFile[] {
  const primary = listAppLogFiles(deps.logDirectory)
  if (primary && primary.length > 0) return primary
  const fallbackDirectory = deps.fallbackLogDirectory ?? fallbackLogDirectory()
  if (fallbackDirectory && fallbackDirectory !== deps.logDirectory) {
    const fallback = listAppLogFiles(fallbackDirectory)
    if (fallback && fallback.length > 0) return fallback
  }
  return primary ?? []
}

function selectLogDays(
  files: AppLogFile[],
  createdAtMs: number,
  now: Date,
  budget: LogBudget,
): LogDay[] {
  const startDay = utcDay(new Date(createdAtMs))
  const endDay = utcDay(now)
  const byDay = new Map(
    files
      .filter((file) => file.day >= startDay && file.day <= endDay)
      .map((file) => [file.day, file]),
  )

  const days: LogDay[] = []
  let newestExisting = true
  for (const day of daysBetween(startDay, endDay).reverse()) {
    const file = byDay.get(day)
    if (!file) {
      days.push({ day, log: null })
      continue
    }
    days.push({ day, log: file, allotment: budget.take(file.size, { truncate: newestExisting }) })
    newestExisting = false
  }
  return days
}

async function readTail(filePath: string, bytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - bytes)
    const length = size - start
    const data = Buffer.alloc(length)
    await handle.read(data, 0, length, start)
    return data
  } finally {
    await handle.close()
  }
}

async function readAllotted(log: FoundLog, allotment: Allotment): Promise<Buffer | null> {
  if (allotment.kind === 'dropped') return null
  return allotment.kind === 'truncated' ? readTail(log.path, allotment.kept) : fs.readFile(log.path)
}

function allotmentNote(allotment: Allotment, size: number): string {
  if (allotment.kind === 'included') return `(${formatBytes(size)})`
  if (allotment.kind === 'truncated') {
    return `(${formatBytes(allotment.kept)} of ${formatBytes(size)}, tail kept)`
  }
  return '(does not fit the budget)'
}

async function inspectComfyLog(
  logPath: string | null | undefined,
  createdAtMs: number,
  budget: LogBudget,
): Promise<ComfyLog | null> {
  if (!logPath) return null
  const name = path.basename(logPath)
  try {
    const stat = await fs.stat(logPath)
    if (!stat.isFile()) return { kind: 'absent', name, reason: 'not a file' }
    if (stat.mtimeMs < createdAtMs) {
      return { kind: 'absent', name, reason: 'outside the Session lifetime' }
    }
    const allotment = budget.take(stat.size)
    return { kind: 'found', name, size: stat.size, path: logPath, allotment }
  } catch {
    return { kind: 'absent', name, reason: 'not found' }
  }
}

type ManifestSections = {
  startDay: string
  endDay: string
  days: LogDay[]
  droppedSummaryDays: string[]
  comfy: ComfyLog | null
  hermes: string[]
  recent: string[]
}

function dayLine(day: LogDay): string {
  if (!day.log) return `${day.day}  absent`
  const { kind } = day.allotment
  return `${day.day}  ${kind.padEnd(9)}  ${day.log.name} ${allotmentNote(day.allotment, day.log.size)}`
}

function comfyLines(comfy: ComfyLog | null): string[] {
  if (!comfy) return []
  const status =
    comfy.kind === 'absent'
      ? `absent (${comfy.reason})`
      : `${comfy.allotment.kind} ${allotmentNote(comfy.allotment, comfy.size)}`
  return ['', 'ComfyUI', '-------', `${comfy.name}  ${status}`]
}

function manifestFor(sections: ManifestSections) {
  const lines = [
    'AI Playground Bug Report - logs',
    '===============================',
    `Window: UTC days ${sections.startDay} .. ${sections.endDay} (Session creation day through report day).`,
    'Each aip-YYYY-MM-DD.log holds one UTC day.',
    `Budget: ${formatBytes(BUG_REPORT_LOG_BUDGET_BYTES)} of source bytes, spent newest day first.`,
    `The ComfyUI log is counted first, then the Hermes logs, then ${RECENT_LOG_NAME}, then the app`,
    'log days.',
    '',
    ...sections.days.map(dayLine),
    ...sections.droppedSummaryDays,
    ...comfyLines(sections.comfy),
    ...sections.hermes,
    ...sections.recent,
  ]
  return `${lines.join('\n')}\n`
}

type LogSources = {
  now: Date
  startDay: string
  endDay: string
  appLogs: AppLogFile[]
  recentLog: RecentLogSnapshot
}

type SessionSummaries = { summaries: TurnSummary[]; sourceDays: string[] }

function logSourcesFor(deps: BugReportDeps, file: SessionFile): LogSources {
  const now = deps.now()
  return {
    now,
    startDay: utcDay(new Date(file.createdAt)),
    endDay: utcDay(now),
    appLogs: chooseAppLogs(deps),
    recentLog: deps.recentLog ?? { entries: [], dropped: false },
  }
}

function sessionTurnRef(file: SessionFile) {
  return { sessionId: file.id, harnessSessionIds: new Set(harnessIds(file)) }
}

async function readSessionSummaries(
  file: SessionFile,
  sources: LogSources,
): Promise<SessionSummaries> {
  const session = sessionTurnRef(file)
  const summaries = sessionTurnSummaries(
    turnSummariesInRecentLog(sources.recentLog.entries),
    session,
  )
  const sourceDays: string[] = []
  for (const log of sources.appLogs) {
    if (log.day < sources.startDay || log.day > sources.endDay) continue
    const own = sessionTurnSummaries(await turnSummariesInAppLogFile(log.path), session)
    if (own.length === 0) continue
    summaries.push(...own)
    sourceDays.push(log.day)
  }
  return { summaries, sourceDays }
}

function turnWindowsFor(file: SessionFile, summaries: TurnSummary[], now: Date): TurnWindow[] {
  const windows = sessionTurnSummaryWindows(summaries, sessionTurnRef(file))
  // A turn still running has no Turn Summary yet, and is often the one being reported.
  const running = sessionTurnStartedAt(file.id)
  if (running !== undefined) windows.push({ startMs: running, endMs: now.getTime() })
  return windows
}

function droppedSummaryDayLines(days: LogDay[], sourceDays: string[]): string[] {
  const names = days.flatMap((day) =>
    day.log && day.allotment.kind === 'dropped' && sourceDays.includes(day.day)
      ? [day.log.name]
      : [],
  )
  if (names.length === 0) return []
  return [
    '',
    `Turn windows were also taken from Turn Summaries in ${names.join(', ')}, which the budget dropped.`,
  ]
}

function recentLogEntry(
  recent: RecentAppLog,
  budget: LogBudget,
  scrubHome: TextMapper,
): Buffer | null {
  if (recent.text === null) return null
  const data = Buffer.from(scrubHome(recent.text), 'utf8')
  const allotment = budget.take(data.length)
  if (allotment.kind === 'truncated') {
    recent.manifest.push(`truncated to ${allotment.kept} of ${data.length} bytes (tail kept)`)
  } else if (allotment.kind === 'dropped') {
    recent.manifest.push('dropped (does not fit the budget)')
  }
  return tailOf(data, allotment)
}

async function collectLogs(
  deps: BugReportDeps,
  file: SessionFile,
  hermesSessions: HermesHarnessSession[],
  sources: LogSources,
  summaries: SessionSummaries,
): Promise<{ entries: ZipEntry[]; manifest: string }> {
  const { now, startDay, endDay, appLogs, recentLog } = sources
  const createdAtMs = file.createdAt
  const budget = createLogBudget(BUG_REPORT_LOG_BUDGET_BYTES)
  const scrubHome = homeScrubber(os.homedir())
  const entries: ZipEntry[] = []

  const comfy = await inspectComfyLog(deps.comfyuiLogPath, createdAtMs, budget)
  if (comfy?.kind === 'found') {
    const data = await readAllotted(comfy, comfy.allotment)
    if (data) entries.push({ entry: `${LOGS_DIR}/${comfy.name}`, data })
  }

  const hermes = await collectHermesLogs({
    hermesHome: deps.hermes?.home,
    harnessSessions: hermesSessions,
    utcOffsetMinutes: deps.environment?.utcOffsetMinutes ?? -now.getTimezoneOffset(),
    timeZone: deps.environment?.timeZone || undefined,
    budget,
    scrubHome,
    turnSummaryWindows: turnWindowsFor(file, summaries.summaries, now),
  })
  for (const log of hermes.entries) {
    entries.push({ entry: `${HERMES_LOGS_DIR}/${log.name}`, data: log.data })
  }

  const recent = recentAppLog(recentLog, hermes.windows)
  const recentData = recentLogEntry(recent, budget, scrubHome)
  if (recentData) entries.push({ entry: `${LOGS_DIR}/${RECENT_LOG_NAME}`, data: recentData })

  const days = selectLogDays(appLogs, createdAtMs, now, budget)
  for (const day of days) {
    const data = day.log ? await readAllotted(day.log, day.allotment) : null
    if (data && day.log) entries.push({ entry: `${LOGS_DIR}/${day.log.name}`, data })
  }

  return {
    entries,
    manifest: manifestFor({
      startDay,
      endDay,
      days,
      droppedSummaryDays: droppedSummaryDayLines(days, summaries.sourceDays),
      comfy,
      hermes: hermes.manifest,
      recent: recent.manifest,
    }),
  }
}

function harnessReadme(harness: HarnessRecords): string[] {
  const lines = ['', 'Harness Sessions', '----------------']
  if (harness.included.length === 0 && harness.missing.length === 0) {
    lines.push('None referenced.')
    return lines
  }
  if (harness.included.length > 0) {
    lines.push('Included:')
    for (const id of harness.included) lines.push(`  ${id}`)
  }
  if (harness.missing.length > 0) {
    lines.push('Missing (record not found):')
    for (const id of harness.missing) lines.push(`  ${id}`)
  }
  return lines
}

function hermesReadme(config: HermesConfigEntry | null): string[] {
  if (!config) return []
  return [
    `${HERMES_CONFIG_ENTRY} - Hermes' config.yaml as it was when the report was made, with every`,
    '  value under a key naming a key, token, secret, authorization or password replaced by',
    '  <redacted>, and so are URL credentials, secret query parameters, Bearer/Basic values, the',
    "  value after a --key/--token style flag and well-known token formats; the user's home folder",
    "  is replaced by ~. A secret in any other form stays, so look it over before sharing. Hermes'",
    '  .env is never included.',
    `  ${ENVIRONMENT_ENTRY} "hermes" lists which web search provider and proxy variables AI`,
    "  Playground passes to Hermes were set, never their values. A key kept only in Hermes' own",
    '  .env is not listed.',
    ...(config.kind === 'omitted' ? [`  ${config.note}`] : []),
  ]
}

type ReadmeSections = {
  file: SessionFile
  now: Date
  harness: HarnessRecords
  hermesConfig: HermesConfigEntry | null
  hermesTranscripts: HermesTranscripts
}

function readmeFor({
  file,
  now,
  harness,
  hermesConfig,
  hermesTranscripts,
}: ReadmeSections): string {
  return (
    [
      'AI Playground Bug Report',
      '========================',
      '',
      `Session: ${file.title || 'Untitled Session'}`,
      `Session id: ${file.id}`,
      `Session created (UTC): ${new Date(file.createdAt).toISOString()}`,
      `Report generated (UTC): ${now.toISOString()}`,
      '',
      'Times',
      '-----',
      'All times in this archive are UTC unless stated otherwise. App log lines start with a UTC',
      'ISO timestamp; logs written before that format was introduced start with HH:MM:SS in the',
      "reporter's local time. ComfyUI log lines use ComfyUI's own local-time stamps, and Hermes'",
      "agent.log and gui.log lines the reporter's local time without an offset. The reporter's",
      `timezone and UTC offset are in ${ENVIRONMENT_ENTRY}.`,
      '',
      'Contents',
      '--------',
      `${SESSION_ENTRY} - the Session record, unmodified.`,
      `${HISTORY_ENTRY} - the Session history ledger, unmodified.`,
      `${HARNESS_DIR}/<harness-session-id>.json - each Harness Session record the Session references`,
      '  (current, retired and Task Run), parsed and with inline media removed.',
      `${HERMES_TRANSCRIPT_DIR}/<hermes-session-id>.jsonl - Hermes' own stored transcript of each Hermes`,
      '  harness session and its compression continuations, from `hermes sessions export --redact`,',
      '  with inline media and home paths removed. It is the full conversation, including every',
      '  tool result in full and fetched page content.',
      `${ENVIRONMENT_ENTRY} - app and machine summary: version and commit, platform, timezone and`,
      '  UTC offset, Hardware Mode, selected device, backend versions, selected model ids and the',
      "  Session's used presets.",
      '  It carries no tokens and no user home paths.',
      `${LOGS_DIR}/aip-YYYY-MM-DD.log - the app log for each UTC day overlapping the Session.`,
      '  Each agent turn ends with a turn-summary line (JSON): Session, harness, model, times and',
      '  outcome; toolNames are the AI Playground tools the turn was offered, harnessToolNames',
      "  Pi's own file and shell tools. A turn typed in Hermes' dashboard has no start, model or",
      "  toolNames: they are not known when it is copied in; Hermes' log has them.",
      `${LOGS_DIR}/${RECENT_LOG_NAME} - this app run's info, warn and error lines (debug lines too when`,
      "  debug logging is on), kept in memory by the app and cut to the Session's turns (padded a",
      '  few seconds); one line per entry as <utc-iso>|<level>|<source>|<message>, with the',
      "  user's home folder replaced by ~. Earlier runs are not covered.",
      `${LOGS_DIR}/comfyui_<port>.log - the running ComfyUI backend's current log, when it overlaps.`,
      `${HERMES_LOGS_DIR}/agent.log - Hermes' own log cut to this Session: lines tagged with one of its`,
      '  Hermes Harness Session ids, plus untagged lines inside its Hermes turns (padded a few',
      "  seconds), minus Hermes' startup noise. Lines are verbatim, in the reporter's local time,",
      "  except that the user's home folder is replaced by ~ in these files.",
      `${HERMES_LOGS_DIR}/gui.log, tui_gateway_crash.log - Hermes dashboard and chat-terminal logs, cut`,
      '  to the same turn windows; written only when a line falls inside one.',
      ...hermesReadme(hermesConfig),
      `${MANIFEST_ENTRY} - which log days were included, truncated, dropped or absent, and which`,
      '  Hermes log files were read and how many lines were kept.',
      `${README_ENTRY} - this file.`,
      ...harnessReadme(harness),
      ...hermesTranscriptReadme(hermesTranscripts),
      '',
      'Known gaps',
      '----------',
      'A referenced Harness Session with no record on disk is listed above as missing; the rest of',
      'the archive is still complete.',
      "ComfyUI's older rotated log files beyond the current one are not included.",
      "aiDAPTIV's own debug log is not included; only logs that reach the app log are.",
      'Once the app window is open, main-process warn and error lines reach the app log file only',
      'through the renderer console, at most 10 lines a second, relabelled "renderer". Info lines',
      `reach it not at all; they are only in ${RECENT_LOG_NAME}, for the run the report was made in.`,
      'So a sparse app log does not mean the app was quiet.',
      "This archive includes the Session's conversation text, so treat it as sensitive.",
      'Attachments, the Session Workspace, generated media and Mounted Folders are never included.',
      `App logs are limited to ${formatBytes(BUG_REPORT_LOG_BUDGET_BYTES)} of source bytes in total,`,
      `ComfyUI and Hermes included; Hermes' files take at most ${formatBytes(HERMES_LOG_CAP_BYTES)} of it.`,
      'Newest entries are kept; an oversized newest entry is truncated to its tail and older days',
      'are dropped.',
      'Untagged Hermes lines are selected by time only, so lines of a turn that ran in another Session',
      'at the same time can appear. Lines tagged with another Hermes session are always left out.',
      "Hermes log times carry no offset; they are read in the reporter's time zone, each at its own",
      "date's offset. Without a known time zone the report-time UTC offset is used, and a daylight",
      'saving change inside the Session then shifts its turn windows by an hour.',
      'Logs come from the primary log directory, or the per-user fallback when the primary one has no',
      'log files or cannot be read. The two directories are not merged.',
    ].join('\n') + '\n'
  )
}

export async function readBugReportSession(sessionId: string): Promise<SessionFile> {
  const read = await readSessionFile(sessionId)
  if (read.status !== 'ok') throw new Error(`The Session ${sessionId} could not be read.`)
  return read.file
}

export async function writeSessionBugReport(
  sessionId: string,
  destinationPath: string,
  deps: BugReportDeps,
  sessionFile?: SessionFile,
): Promise<BugReportArchive> {
  const file = sessionFile ?? (await readBugReportSession(sessionId))

  const sources = logSourcesFor(deps, file)
  const summaries = await readSessionSummaries(file, sources)
  const [record, history, harness] = await Promise.all([
    readSessionFileText(sessionId),
    readHistoryFile(sessionId),
    collectHarnessRecords(file, summaries.summaries),
  ])
  const hermesTranscripts = await collectSessionHermesTranscripts(
    harness.hermes.map((session) => session.id),
    deps.hermes?.cli,
  )
  const logs = await collectLogs(deps, file, harness.hermes, sources, summaries)
  const environment = environmentFor(file, deps.environment, deps.hermes)
  const hermesConfig = deps.hermes
    ? await readHermesConfigEntry(deps.hermes.home, os.homedir())
    : null
  const hermesEntries = hermesConfig?.kind === 'included' ? [HERMES_CONFIG_ENTRY] : []

  const zip = new AdmZip()
  zip.addFile(SESSION_ENTRY, Buffer.from(record, 'utf8'))
  zip.addFile(HISTORY_ENTRY, Buffer.from(history, 'utf8'))
  for (const entry of harness.entries) zip.addFile(entry.entry, entry.data)
  for (const entry of hermesTranscripts.entries) zip.addFile(entry.entry, entry.data)
  zip.addFile(ENVIRONMENT_ENTRY, Buffer.from(`${JSON.stringify(environment, null, 2)}\n`, 'utf8'))
  if (hermesConfig?.kind === 'included') {
    zip.addFile(HERMES_CONFIG_ENTRY, Buffer.from(hermesConfig.text, 'utf8'))
  }
  for (const log of logs.entries) zip.addFile(log.entry, log.data)
  zip.addFile(MANIFEST_ENTRY, Buffer.from(logs.manifest, 'utf8'))
  zip.addFile(
    README_ENTRY,
    Buffer.from(
      readmeFor({ file, now: deps.now(), harness, hermesConfig, hermesTranscripts }),
      'utf8',
    ),
  )

  const directory = path.dirname(destinationPath)
  const temporary = path.join(
    directory,
    `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.tmp`,
  )
  try {
    await fs.mkdir(directory, { recursive: true })
    await zip.writeZipPromise(temporary)
    await fs.rename(temporary, destinationPath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }

  return {
    path: destinationPath,
    entries: [
      README_ENTRY,
      ENVIRONMENT_ENTRY,
      SESSION_ENTRY,
      HISTORY_ENTRY,
      ...harness.entries.map((entry) => entry.entry),
      ...hermesTranscripts.entries.map((entry) => entry.entry),
      ...hermesEntries,
      MANIFEST_ENTRY,
      ...logs.entries.map((log) => log.entry),
    ],
    title: file.title,
  }
}
