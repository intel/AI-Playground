import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// What the Session module keeps for agent presets: one Harness Session per
// (Session, agent preset), and the display timeline the renderer saves. Asserted on the Session Folder's own files.

const dirs = vi.hoisted(() => ({ real: '', demo: '' }))

vi.mock('../../adapters/trash', async () => {
  const fs = await import('node:fs/promises')
  return { moveToTrash: (target: string) => fs.rm(target, { recursive: true, force: true }) }
})

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => dirs.real,
  getLegacySessionsDir: () => dirs.real,
  getAppWorkspacesDir: () => `${dirs.real}-workspaces`,
  getSessionsDemoDir: () => dirs.demo,
  getLegacySessionsDemoDir: () => dirs.demo,
  getAppWorkspacesDemoDir: () => `${dirs.demo}-workspaces`,
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const announced = vi.hoisted(() => [] as { id: string; timeline: unknown[] }[])

vi.mock('../../kernel/kernelBus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../kernel/kernelBus')>()),
  emitSessionChanged: (document: { id: string; timeline: unknown[] }) => announced.push(document),
}))

const { createSession, deleteSession, onSessionDeleted, openSession } =
  await import('../../session/sessions')
const { sessionWorkspaceDir } = await import('../../session/sessionWorkspace')
const { resetSessionsForTest, setSessionDeps } = await import('../../session/sessions')
const { harnessSessionFor } = await import('../../session/sessionHarness')
const { removeTimelineMessages, upsertTimelineMessages } =
  await import('../../session/sessionTimeline')

beforeAll(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-session-agent-'))
  dirs.real = path.join(root, 'sessions')
  dirs.demo = path.join(root, 'sessions-demo')
})

beforeEach(() => {
  setSessionDeps({ isDemoMode: () => false })
})

afterEach(async () => {
  resetSessionsForTest()
  await fs.rm(dirs.real, { recursive: true, force: true })
})

async function sessionJson(id: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(path.join(dirs.real, id, 'session.json'), 'utf8'))
}

describe('Harness Sessions of a Session', () => {
  it('mints one Harness Session per agent preset and returns it again', async () => {
    const session = await createSession()

    const first = await harnessSessionFor(session.id, 'Agent')
    const again = await harnessSessionFor(session.id, 'Agent')
    const other = await harnessSessionFor(session.id, 'Game Agent')

    expect(first.harnessSessionId).toMatch(/^aipg-agent-/)
    expect(again.harnessSessionId).toBe(first.harnessSessionId)
    expect(other.harnessSessionId).not.toBe(first.harnessSessionId)
    expect((await sessionJson(session.id)).harnessSessions).toEqual({
      Agent: first.harnessSessionId,
      'Game Agent': other.harnessSessionId,
    })
  })

  it('leaves session.json untouched when the Harness Session already exists', async () => {
    const session = await createSession()
    await harnessSessionFor(session.id, 'Agent')
    const file = path.join(dirs.real, session.id, 'session.json')
    const pretty = JSON.stringify(await sessionJson(session.id), null, 2)
    await fs.writeFile(file, pretty, 'utf8')

    await harnessSessionFor(session.id, 'Agent')

    expect(await fs.readFile(file, 'utf8')).toBe(pretty)
  })

  it("roots the agent's workspace in the Session's files folder", async () => {
    const session = await createSession()

    const { workspaceDir } = await harnessSessionFor(session.id, 'Agent')

    expect(workspaceDir).toBe(sessionWorkspaceDir(session.id))
  })

  it("tells deletion listeners the deleted Session's Harness Sessions", async () => {
    const session = await createSession()
    const { harnessSessionId } = await harnessSessionFor(session.id, 'Agent')
    const heard: string[][] = []
    onSessionDeleted((_id, deleted) => {
      heard.push(Object.values(deleted?.harnessSessions ?? {}))
    })

    await deleteSession(session.id)

    expect(heard).toEqual([[harnessSessionId]])
  })
})

describe('display timeline', () => {
  it('appends new messages and replaces ones it already holds, keeping their place', async () => {
    const session = await createSession()
    const user = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }
    const draft = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'wor' }] }
    const settled = { ...draft, parts: [{ type: 'text', text: 'working' }] }
    const next = { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'again' }] }

    await upsertTimelineMessages(session.id, [user, draft])
    await upsertTimelineMessages(session.id, [user, settled, next])

    expect((await openSession(session.id)).timeline).toEqual([user, settled, next])
  })

  it("keeps a message's first-settled createdAt across a later re-save", async () => {
    const session = await createSession()
    const answer = {
      id: 'a1',
      role: 'assistant',
      parts: [{ type: 'text', text: 'done' }],
      createdAt: 1_000,
    }
    const restamped = { ...answer, createdAt: 9_000 }

    await upsertTimelineMessages(session.id, [answer])
    await upsertTimelineMessages(session.id, [restamped])

    expect((await openSession(session.id)).timeline).toEqual([answer])
  })

  it('never stamps a message that settled before timestamps existed', async () => {
    const session = await createSession()
    const old = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'done' }] }
    const restamped = { ...old, createdAt: 9_000 }

    await upsertTimelineMessages(session.id, [old])
    await upsertTimelineMessages(session.id, [restamped])

    expect((await openSession(session.id)).timeline).toEqual([old])
  })

  // A Session change announced meanwhile, such as the Workspace following the title, carries
  // the timeline it read; the window replaces its own with whichever arrives last.
  it('announces the saved timeline, so an earlier announcement cannot hide a reply', async () => {
    const session = await createSession()
    const reply = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'done' }] }

    await upsertTimelineMessages(session.id, [reply])

    const last = announced.filter((document) => document.id === session.id).at(-1)
    expect(last?.timeline).toEqual([reply])
  })

  it('announces a removal too, so a window that did not delete the turn drops it', async () => {
    const session = await createSession()
    const user = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }
    const reply = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'hello' }] }

    await upsertTimelineMessages(session.id, [user, reply])
    await removeTimelineMessages(session.id, ['a1'])

    const last = announced.filter((document) => document.id === session.id).at(-1)
    expect(last?.timeline).toEqual([user])
  })
})
