import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionFile } from '@/types/sessionIpc'

const dirs = vi.hoisted(() => ({ real: '', demo: '', agent: '', agentDemo: '' }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => dirs.real,
  getLegacySessionsDir: () => dirs.real,
  getAppWorkspacesDir: () => `${dirs.real}-workspaces`,
  getSessionsDemoDir: () => dirs.demo,
  getLegacySessionsDemoDir: () => dirs.demo,
  getAppWorkspacesDemoDir: () => `${dirs.demo}-workspaces`,
  getAgentSessionsDir: () => dirs.agent,
  getAgentSessionsDemoDir: () => dirs.agentDemo,
}))

vi.mock('../../observability/logger', async () => {
  const appLogFiles = await import('../../observability/appLogFiles')
  return {
    appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    listAppLogFiles: appLogFiles.listAppLogFiles,
    fallbackLogDirectory: () => logsFallback,
  }
})

vi.mock('../../kernel/kernelBus', () => ({
  emitSessionChanged: vi.fn(),
  emitSessionGroupsChanged: vi.fn(),
  emitSessionTurns: vi.fn(),
  emitStored: vi.fn(),
}))

const { createSessionFolder, resetSessionFilesForTest, setSessionFileDeps } =
  await import('../../persist/sessionFiles')
const { resetAgentSessionFilesForTest, saveAgentSession, setAgentSessionFileDeps } =
  await import('../../persist/agentSessionFiles')
const { BUG_REPORT_LOG_BUDGET_BYTES, writeSessionBugReport } =
  await import('../../session/sessionBugReport')
const { HERMES_LOG_CAP_BYTES } = await import('../../session/bugReportHermesLog')
const { claimSessionTurn, resetSessionTurnsForTest } = await import('../../session/sessionTurns')
type BugReportDeps = import('../../session/sessionBugReport').BugReportDeps

const SESSION_ID = 'hermes-session'
const OWN = 'aipg-agent-dc277a22'
const OTHER = 'aipg-agent-6da6b414'
const PI = 'aipg-agent-pi000001'

let root = ''
let destination = ''
let logsPrimary = ''
let logsFallback = ''
let hermesHome = ''

const AGENT_LOG_1 = [
  "2026-12-09 10:10:35,560 INFO hermes_cli.plugins: Plugin 'browser-browser-use' registered browser provider: browser-use",
  '2026-12-09 10:10:36,913 WARNING hermes.security_audit:   [security 1/1] SSH password authentication is ENABLED (default — no explicit directive).',
  `2026-12-09 10:11:10,655 INFO [${OWN}] agent.turn_context: conversation turn: session=${OWN} model=Qwen3.5-9B provider=custom platform=api_server history=0 msg='say hello'`,
  '2026-12-09 10:11:10,700 INFO tools.registry: check_fn _browser_cdp_check returned False; dependent tools will be unavailable this turn',
  `2026-12-09 10:11:59,294 INFO [${OWN}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) api_calls=1`,
].join('\n')

const AGENT_LOG = [
  `2026-12-11 10:14:43,170 INFO [${OTHER}] agent.turn_context: conversation turn: session=${OTHER} model=Qwen3.5-9B history=0 msg='summarise the page'`,
  `2026-12-11 10:15:57,466 INFO [${OTHER}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) api_calls=2`,
  '2026-12-11 10:17:14,065 INFO gateway.run: inbound message: platform=api_server user=h:c8061a7850 chat=h:abe3e11c2c msg_len=57 reply_to_id=None',
  `2026-12-11 10:17:14,122 INFO [${OWN}] agent.turn_context: conversation turn: session=${OWN} model=Qwen3.5-9B provider=custom platform=api_server history=2 msg='fetch the page'`,
  '2026-12-11 10:18:01,203 INFO tools.web_tools: Web extract via firecrawl: 1 URL(s)',
  `2026-12-11 10:18:02,247 WARNING [${OWN}] agent.tool_executor: Tool web_extract returned error (1.10s): {   "results": [     {       "url": "https://example.org",       "error": "Keyless Firecrawl extract failed"`,
  `2026-12-11 10:18:22,759 INFO [${OWN}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) api_calls=3`,
  `2026-12-11 10:18:22,812 INFO gateway.run: response ready: platform=api_server chat=${OWN} session=agent:main:api_server:dm:${OWN} time=68.7s api_calls=3 response=805 chars`,
  '2026-12-11 10:30:00,000 INFO tools.web_tools: Web search via keenable: unrelated (limit: 5)',
  '',
].join('\n')

const GUI_LOG = [
  '2026-12-11 10:00:00,000 INFO tui_gateway.ws: ws accepted peer=127.0.0.1:50000',
  '2026-12-11 10:17:12,992 INFO hermes_cli.web_server: pty accepted peer=127.0.0.1 mode=loopback cred=token',
  '',
].join('\n')

const CRASH_LOG = [
  '[tui-parent] 2026-12-09T09:12:46.422Z graceful-exit received signal=SIGHUP → killing gateway',
  '',
].join('\n')

function sessionFile(harnessIds: string[]): SessionFile {
  return {
    schemaVersion: 1,
    id: SESSION_ID,
    title: 'Hermes Session',
    renamed: false,
    pinned: false,
    createdAt: Date.UTC(2026, 11, 9, 9, 0, 0),
    updatedAt: Date.UTC(2026, 11, 11, 9, 30, 0),
    presetsUsed: [],
    timeline: [],
    settings: {},
    harnessSessions: { Assistant: harnessIds[0] ?? '' },
    harnessWorkspaces: {},
    retiredHarnessSessions: harnessIds.slice(1),
    taskRunHarnessSessions: [],
    updateCursors: {},
    hiddenMessageIds: [],
    reachable: false,
    includedInOverviews: false,
  }
}

async function saveHarness(id: string, harness: 'pi' | 'hermes', createdAt: number) {
  await saveAgentSession({
    id,
    workspaceDir: '',
    title: id,
    createdAt,
    updatedAt: createdAt,
    settings: { harness },
    messages: [],
  })
}

async function saveRecordWithoutReply(id: string) {
  await saveAgentSession({
    id,
    workspaceDir: '',
    title: id,
    createdAt: Date.UTC(2026, 11, 9, 9, 11, 0),
    updatedAt: Date.UTC(2026, 11, 9, 9, 11, 0),
    messages: [{ id: 'ask', role: 'user', parts: [] }],
  })
}

async function writeHermesLogs(files: Record<string, string>): Promise<void> {
  const directory = path.join(hermesHome, 'logs')
  await fs.mkdir(directory, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    await fs.writeFile(path.join(directory, name), text)
  }
}

function reportDeps(overrides: Partial<BugReportDeps> = {}): BugReportDeps {
  return {
    now: () => new Date(Date.UTC(2026, 11, 11, 10, 0, 0)),
    logDirectory: logsPrimary,
    fallbackLogDirectory: logsFallback,
    comfyuiLogPath: null,
    hermes: { home: hermesHome, env: {}, cli: async () => undefined },
    environment: {
      app: { version: '1.2.3', commit: 'abc1234' },
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '25.0.0',
      timeZone: 'Europe/Berlin',
      utcOffsetMinutes: 60,
      hardwareMode: 'studio',
      device: null,
      backendVersions: {},
      selectedModelIds: [],
    },
    ...overrides,
  }
}

async function report(overrides: Partial<BugReportDeps> = {}): Promise<AdmZip> {
  const target = path.join(destination, 'report.zip')
  await writeSessionBugReport(SESSION_ID, target, reportDeps(overrides))
  return new AdmZip(target)
}

function hermesEntries(zip: AdmZip): string[] {
  return zip
    .getEntries()
    .map((entry) => entry.entryName)
    .filter((name) => name.startsWith('logs/hermes/'))
    .sort()
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-bug-report-hermes-'))
  dirs.real = path.join(root, 'sessions')
  dirs.demo = path.join(root, 'sessions-demo')
  dirs.agent = path.join(root, 'agent-sessions')
  dirs.agentDemo = path.join(root, 'agent-sessions-demo')
  destination = path.join(root, 'out')
  logsPrimary = path.join(root, 'logs')
  logsFallback = path.join(root, 'logs-fallback')
  hermesHome = path.join(root, 'hermes')
})

beforeEach(async () => {
  setSessionFileDeps({ isDemoMode: () => false })
  setAgentSessionFileDeps({ isDemoMode: () => false })
  for (const dir of Object.values(dirs)) await fs.rm(dir, { recursive: true, force: true })
  for (const dir of [destination, logsPrimary, logsFallback, hermesHome]) {
    await fs.rm(dir, { recursive: true, force: true })
  }
  await fs.mkdir(destination, { recursive: true })
})

afterEach(() => {
  resetSessionTurnsForTest()
  resetSessionFilesForTest()
  resetAgentSessionFilesForTest()
})

describe('Bug Report Hermes log', () => {
  it("writes the Session's cut of agent.log and its backups, verbatim", async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 9, 9, 11, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG, 'agent.log.1': AGENT_LOG_1 })

    const zip = await report()

    expect(hermesEntries(zip)).toEqual(['logs/hermes/agent.log'])
    const lines = zip.readAsText('logs/hermes/agent.log').trimEnd().split('\n')
    expect(lines).toEqual([
      AGENT_LOG_1.split('\n')[2],
      AGENT_LOG_1.split('\n')[4],
      ...AGENT_LOG.split('\n').slice(2, 8),
    ])
  })

  it('recognises a Hermes record by its replies when it carries no settings', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveAgentSession({
      id: OWN,
      workspaceDir: '',
      title: OWN,
      createdAt: Date.UTC(2026, 11, 9, 9, 11, 0),
      updatedAt: Date.UTC(2026, 11, 9, 9, 11, 0),
      messages: [
        { id: 'ask', role: 'user', parts: [] },
        { id: 'turn-reply', role: 'assistant', metadata: { harness: 'hermes' }, parts: [] },
      ],
    })
    await writeHermesLogs({ 'agent.log': AGENT_LOG })

    const zip = await report()

    expect(hermesEntries(zip)).toEqual(['logs/hermes/agent.log'])
  })

  it('recognises the Assistant record of a Hermes Session before any reply was saved', async () => {
    await createSessionFolder({ ...sessionFile([OWN]), assistantHarness: 'hermes' })
    await saveRecordWithoutReply(OWN)
    await writeHermesLogs({ 'agent.log': AGENT_LOG })

    const zip = await report()

    expect(hermesEntries(zip)).toEqual(['logs/hermes/agent.log'])
  })

  it('recognises an Agent Run record with no saved reply by its Turn Summary', async () => {
    await createSessionFolder({ ...sessionFile([]), taskRunHarnessSessions: [OWN] })
    await saveRecordWithoutReply(OWN)
    await writeHermesLogs({ 'agent.log': AGENT_LOG })
    await fs.mkdir(logsPrimary, { recursive: true })
    const summary = {
      harnessSessionId: OWN,
      turnId: 'run-1',
      harness: 'hermes',
      origin: 'task-run',
      startedAt: '2026-12-11T09:17:00.000Z',
      endedAt: '2026-12-11T09:19:00.000Z',
      outcome: 'cancelled',
    }
    await fs.writeFile(
      path.join(logsPrimary, 'aip-2026-12-11.log'),
      `2026-12-11T09:19:00.000Z|turn-summary|${JSON.stringify(summary)}\n`,
    )

    const zip = await report()

    expect(hermesEntries(zip)).toEqual(['logs/hermes/agent.log'])
  })

  it('recognises the record of a Hermes turn still in flight', async () => {
    await createSessionFolder({ ...sessionFile([]), taskRunHarnessSessions: [OWN] })
    await saveRecordWithoutReply(OWN)
    await writeHermesLogs({ 'agent.log': AGENT_LOG })
    claimSessionTurn(SESSION_ID, {
      turnId: 'run-1',
      kind: 'agent',
      harnessSessionId: OWN,
      harness: 'hermes',
    })

    const zip = await report()

    expect(hermesEntries(zip)).toEqual(['logs/hermes/agent.log'])
  })

  it('states the files read, the lines kept and the local-time offset in the manifest', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 9, 9, 11, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG, 'agent.log.1': AGENT_LOG_1 })

    const manifest = (await report()).readAsText('logs/manifest.txt')

    expect(manifest).toContain('Hermes')
    expect(manifest).toContain('Read: agent.log, agent.log.1')
    expect(manifest).toContain('agent.log  8 of 14 lines kept')
    expect(manifest).toContain("the reporter's time zone (Europe/Berlin)")
    expect(manifest).toContain('UTC+01:00')
    expect(manifest).toContain("The Session's first Hermes turn is within the retained log.")
  })

  it('says in the manifest when it falls back to the report-time offset', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 9, 9, 11, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG })
    const base = reportDeps().environment!

    const manifest = (await report({ environment: { ...base, timeZone: '' } })).readAsText(
      'logs/manifest.txt',
    )

    expect(manifest).toContain("reporter's offset at report time, UTC+01:00")
    expect(manifest).toMatch(/daylight saving\s+change inside the Session shifts them by an hour/)
  })

  it('cuts gui.log to the turn windows and leaves out an empty crash log cut', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 11, 9, 17, 0))
    await writeHermesLogs({
      'agent.log': AGENT_LOG,
      'gui.log': GUI_LOG,
      'tui_gateway_crash.log': CRASH_LOG,
    })

    const zip = await report()

    expect(hermesEntries(zip)).toEqual(['logs/hermes/agent.log', 'logs/hermes/gui.log'])
    expect(zip.readAsText('logs/hermes/gui.log')).toBe(`${GUI_LOG.split('\n')[1]}\n`)
  })

  it("replaces the user's home folder with ~ in the Hermes log lines", async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 11, 9, 17, 0))
    const cwd = path.join(os.homedir(), 'AI-Playground', 'hermes')
    const line = `2026-12-11 10:17:20,000 INFO [${OWN}] agent.tool_executor: tool read_file completed (0.01s, 12 chars) cwd=${cwd}`
    await writeHermesLogs({
      'agent.log': `${AGENT_LOG}${line}\n`,
      'gui.log': `2026-12-11 10:17:21,000 INFO hermes_cli.web_server: serving ${cwd}\n`,
    })

    const zip = await report()

    const agent = zip.readAsText('logs/hermes/agent.log')
    expect(agent).toContain(
      `completed (0.01s, 12 chars) cwd=${path.join('~', 'AI-Playground', 'hermes')}`,
    )
    expect(agent).not.toContain(os.homedir())
    expect(zip.readAsText('logs/hermes/gui.log')).toContain(
      `serving ${path.join('~', 'AI-Playground', 'hermes')}`,
    )
  })

  it('notes a Session whose first Hermes turn rotated out of the log', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 1, 9, 0, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG, 'agent.log.1': AGENT_LOG_1 })

    const manifest = (await report()).readAsText('logs/manifest.txt')

    expect(manifest).toContain('rotated out')
  })

  it("says neutrally when Hermes' only log starts after the Session's first Hermes turn", async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 1, 9, 0, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG })

    const manifest = (await report()).readAsText('logs/manifest.txt')

    expect(manifest).toContain(
      "Hermes' log starts after this Session's first Hermes turn; earlier lines are not available.",
    )
    expect(manifest).not.toContain('rotated out')
    expect(manifest).not.toContain('within the retained log')
  })

  it('adds nothing when Hermes is not installed', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 9, 9, 11, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG })

    const zip = await report({ hermes: null })

    expect(hermesEntries(zip)).toEqual([])
    expect(zip.readAsText('logs/manifest.txt')).toContain('Hermes is not installed')
  })

  it('adds nothing when Hermes has no log directory', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 9, 9, 11, 0))

    const zip = await report()

    expect(hermesEntries(zip)).toEqual([])
    expect(zip.readAsText('logs/manifest.txt')).toContain('no log directory')
  })

  it('adds nothing for a Session with only Pi turns', async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi', Date.UTC(2026, 11, 9, 9, 11, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG })

    const zip = await report()

    expect(hermesEntries(zip)).toEqual([])
    expect(zip.readAsText('logs/manifest.txt')).toContain('no Hermes turns')
  })

  it('counts the Hermes files after ComfyUI and before the app log days', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 11, 9, 17, 0))
    await writeHermesLogs({ 'agent.log': AGENT_LOG })
    await fs.mkdir(logsPrimary, { recursive: true })
    const appLog = path.join(logsPrimary, 'aip-2026-12-11.log')
    await fs.writeFile(appLog, '')
    await fs.truncate(appLog, BUG_REPORT_LOG_BUDGET_BYTES)

    const zip = await report()

    const hermesBytes = zip.getEntry('logs/hermes/agent.log')!.getData().length
    expect(zip.getEntry('logs/aip-2026-12-11.log')!.getData().length).toBe(
      BUG_REPORT_LOG_BUDGET_BYTES - hermesBytes,
    )
  })

  it('holds the Hermes files to their own share of the budget, leaving room for the app logs', async () => {
    await createSessionFolder(sessionFile([OWN]))
    await saveHarness(OWN, 'hermes', Date.UTC(2026, 11, 11, 9, 17, 0))
    const call = `2026-12-11 10:17:00,000 INFO [${OWN}] agent.conversation_loop: API call #1: ${'x'.repeat(100)}`
    const huge = [
      `2026-12-11 10:16:21,665 INFO [${OWN}] agent.turn_context: conversation turn: session=${OWN} msg='hi'`,
      ...Array.from({ length: 90_000 }, () => call),
    ].join('\n')
    await writeHermesLogs({ 'agent.log': huge })
    await fs.mkdir(logsPrimary, { recursive: true })
    const appLog = path.join(logsPrimary, 'aip-2026-12-11.log')
    await fs.writeFile(appLog, '')
    await fs.truncate(appLog, 4 * 1024 * 1024)

    const zip = await report()

    expect(zip.getEntry('logs/hermes/agent.log')!.getData().length).toBe(HERMES_LOG_CAP_BYTES)
    expect(zip.getEntry('logs/aip-2026-12-11.log')!.getData().length).toBe(4 * 1024 * 1024)
    expect(zip.readAsText('logs/manifest.txt')).toMatch(/agent\.log .*truncated to/)
  })

  it('describes the Hermes entries and the time-window caveat in the README', async () => {
    await createSessionFolder(sessionFile([OWN]))

    const readme = (await report()).readAsText('README.txt')

    expect(readme).toContain('logs/hermes/agent.log')
    expect(readme).toMatch(/another Session/)
    expect(readme).toMatch(/read in the reporter's time zone, each at its own\s+date's offset/)
    expect(readme).toMatch(/daylight\s+saving change inside the Session then shifts/)
  })
})
