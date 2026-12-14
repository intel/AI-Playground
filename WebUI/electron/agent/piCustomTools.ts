import path from 'node:path'
import fs from 'node:fs'
import { BrowserWindow, net } from 'electron'
import { Type, type TSchema } from 'typebox'
import type { AgentToolResult } from '@earendil-works/pi-coding-agent'
import type { AgentMediaDetails, AgentMediaItem } from '@/types/agentMediaDetails'
import { appLoggerInstance } from '../observability/logger.ts'
import { emitAgentToolImage } from '../kernel/kernelBus.ts'
import { drivenByRemotePeer } from '../kernel/rendererSinks.ts'
import { typedSend } from '../kernel/typedIpc.ts'
import { freeName, moveEntry, nextNumberedName } from '../persist/fileOps.ts'
import { recordedArtifactNamesIn } from '../session/historyArtifacts.ts'
import { noteGeneratedMedia } from './generatedMedia.ts'
import { recordJournalMedia, recordWorkspaceWrite } from './workspaceJournal.ts'
import { sessionFolderMediaUrl } from '@/lib/comfyWorkflow'
import { agentTurns } from './piAgentState.ts'
import { resolveWorkspaceFile, type AgentFiles } from './workspaceAttachments.ts'
import { isWaitingOnUser, onUserWaitChange, whileRendererAnswers } from '../kernel/userWait.ts'

// ── Agent Mode tool plumbing ─────────────────────────────────────────────────
//
// Shared machinery every capability's tools need (the capabilities themselves
// live in capabilities/, the file/shell builtins in piToolOperations.ts):
//
//  - the renderer tool bridge: AIPG tool implementations run in the RENDERER
//    against the Pinia stores that drive ComfyUI, so main only proxies over IPC.
//  - workspace file handling: inlining a workspace image as a data URI on the
//    way in, saving generated media into the workspace on the way out.
//  - skills: writing SKILL.md files and announcing them in the system prompt.
//
// Pi takes TypeBox parameter schemas, and `Type.Unsafe` passes a JSON Schema
// straight through — so the renderer keeps emitting plain JSON Schema and no
// schema conversion is needed on either side.

const logger = appLoggerInstance
const LOG_SOURCE = 'piCustomTools'

/** Pi wants tool output as message content; capability tools return text. */
export function textResult(text: string): AgentToolResult<undefined> {
  return { content: [{ type: 'text', text }], details: undefined }
}

export function jsonResult(value: unknown): AgentToolResult<undefined> {
  return textResult(typeof value === 'string' ? value : JSON.stringify(value ?? null))
}

export function mediaToolResult(
  value: unknown,
  steps?: string[],
  itemsValue?: unknown,
): AgentToolResult<AgentMediaDetails | undefined> {
  // `value` becomes the model-facing JSON; `itemsValue`, when a richer record
  // exists beside the slim one, is where the transcript's UI-facing items come
  // from (full generation settings and dynamic inputs without polluting context).
  const items = generatedItemsOf(itemsValue ?? value)
  const failure = failureOf(value)
  const details =
    items.length > 0 || steps || failure
      ? { items, ...(steps ? { steps } : {}), ...(failure ? { failure } : {}) }
      : undefined
  return { ...jsonResult(value), details }
}

type MediaToolRecord = {
  images?: unknown
  unfinished?: unknown
  success?: unknown
  state?: unknown
  error?: unknown
  message?: unknown
  declined?: unknown
  savedFiles?: unknown
}

function objectsOf(value: unknown): Record<string, unknown>[] {
  return (Array.isArray(value) ? value : []).filter(
    (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
  )
}

// A failed or cancelled run lists only its finished items; its other slots come as `unfinished`.
function generatedItemsOf(value: unknown): AgentMediaItem[] {
  const record = value as MediaToolRecord | null
  const savedFiles = Array.isArray(record?.savedFiles) ? record.savedFiles : []
  const done = objectsOf(record?.images).map((item) => {
    const saved = workspacePaths.get(item)
    return {
      mode: 'imageGen',
      settings: {},
      ...item,
      state: 'done',
      ...(saved && savedFiles.includes(saved) ? { workspacePath: saved } : {}),
    } as AgentMediaItem
  })
  const unfinished = objectsOf(record?.unfinished).map(
    (item) => ({ mode: 'imageGen', settings: {}, ...item }) as AgentMediaItem,
  )
  return [...done, ...unfinished]
}

function failureOf(value: unknown): AgentMediaDetails['failure'] {
  const record = value as MediaToolRecord | null
  if (record?.success !== false) return undefined
  const message = typeof record.message === 'string' ? record.message : undefined
  if (record.state === 'cancelled' || message === 'Generation cancelled.') {
    return { state: 'cancelled' }
  }
  // A declined download or Enable Request is the user's own no, not an error.
  if (record.declined === true) return { state: 'cancelled' }
  const error = typeof record.error === 'string' ? record.error : message
  return { state: 'failed', ...(error ? { error } : {}) }
}

function mediaUrlOf(item: Record<string, unknown>): unknown {
  return item.imageUrl ?? item.videoUrl ?? item.model3dUrl
}

/** The workspace path each saved result entry landed at, which may differ from its URL's name. */
const workspacePaths = new WeakMap<object, string>()

/**
 * Pi types tool parameters as TypeBox but treats them as opaque schema metadata
 * at runtime, so a JSON Schema fragment passes straight through — no structural
 * conversion, and the renderer keeps emitting plain JSON Schema.
 */
export function jsonSchemaParameters(schema: Record<string, unknown>): TSchema {
  return Type.Unsafe(schema)
}

// ── Renderer tool bridge ─────────────────────────────────────────────────────

type PendingToolCall = {
  sessionId: string
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timeout: PausableTimeout
  cleanupAbort?: () => void
}

const pendingToolCalls = new Map<string, PendingToolCall>()
let toolRequestCounter = 0

// Generation can legitimately take many minutes (video workflows, model
// downloads). The renderer tool has its own idle watchdog that fails stalled
// generations, so this is only a safety net against a lost IPC reply.
const TOOL_BRIDGE_TIMEOUT_MS = 30 * 60_000

/** A timeout that stops counting while paused and resumes with what was left. */
type PausableTimeout = { pause: () => void; resume: () => void }

function pausableTimeout(ms: number, onTimeout: () => void): PausableTimeout {
  let remaining = ms
  let startedAt = 0
  let timer: NodeJS.Timeout | null = null
  return {
    pause: () => {
      if (!timer) return
      clearTimeout(timer)
      timer = null
      remaining = Math.max(0, remaining - (Date.now() - startedAt))
    },
    resume: () => {
      if (timer) return
      startedAt = Date.now()
      timer = setTimeout(onTimeout, remaining)
    },
  }
}

// A session waiting on the user has no deadline, so neither have its tool calls.
onUserWaitChange((sessionId, waiting) => {
  for (const call of pendingToolCalls.values()) {
    if (call.sessionId !== sessionId) continue
    if (waiting) call.timeout.pause()
    else call.timeout.resume()
  }
})

let mainWin: BrowserWindow | null = null

export function setToolBridgeWindow(win: BrowserWindow): void {
  mainWin = win
}

/** Renderer's answer to an 'agentMode:executeTool' dispatch (via IPC). */
export function submitAgentToolResult(requestId: string, result: unknown, error?: string): void {
  const pending = pendingToolCalls.get(requestId)
  if (!pending) return
  pendingToolCalls.delete(requestId)
  pending.timeout.pause()
  pending.cleanupAbort?.()
  if (error) pending.reject(new Error(error))
  else pending.resolve(result)
}

/** Settles the renderer tool calls of one session, or of every session when none is named. */
export function rejectPendingToolCalls(reason: string, sessionId?: string): void {
  for (const [requestId, call] of [...pendingToolCalls]) {
    if (sessionId !== undefined && call.sessionId !== sessionId) continue
    // With no session named, the window's page is gone; a remote renderer's calls stay.
    if (sessionId === undefined && drivenByRemotePeer([call.sessionId])) continue
    pendingToolCalls.delete(requestId)
    call.timeout.pause()
    call.cleanupAbort?.()
    call.reject(new Error(reason))
  }
}

export function executeToolInRenderer(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>,
  toolCallId: string,
  abortSignal?: AbortSignal,
): Promise<unknown> {
  if (!mainWin) {
    return Promise.reject(new Error('No renderer window available for tool execution.'))
  }
  return whileRendererAnswers(sessionId, () =>
    dispatchToRenderer(sessionId, toolName, input, toolCallId, abortSignal),
  )
}

function dispatchToRenderer(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>,
  toolCallId: string,
  abortSignal?: AbortSignal,
): Promise<unknown> {
  const requestId = `tool-req-${Date.now()}-${++toolRequestCounter}`
  return new Promise<unknown>((resolve, reject) => {
    const entry: PendingToolCall = {
      sessionId,
      resolve,
      reject,
      timeout: pausableTimeout(TOOL_BRIDGE_TIMEOUT_MS, () => {
        pendingToolCalls.delete(requestId)
        entry.cleanupAbort?.()
        reject(
          new Error(`Tool '${toolName}' timed out after ${TOOL_BRIDGE_TIMEOUT_MS / 60000}min.`),
        )
      }),
    }
    if (!isWaitingOnUser(sessionId)) entry.timeout.resume()
    if (abortSignal) {
      const onAbort = () => {
        // The renderer keeps running its side (no remote cancellation); its late
        // submitToolResult finds no pending entry and no-ops.
        pendingToolCalls.delete(requestId)
        entry.timeout.pause()
        reject(new Error('Tool execution aborted.'))
      }
      abortSignal.addEventListener('abort', onAbort, { once: true })
      entry.cleanupAbort = () => abortSignal.removeEventListener('abort', onAbort)
    }
    pendingToolCalls.set(requestId, entry)
    // `requestId` correlates the IPC reply; `toolCallId` is the model-side id
    // the renderer's UI parts carry, so renderer-side progress (e.g. the media
    // timeline) can be attached to the right tool call while this blocks.
    if (mainWin) {
      typedSend(mainWin.webContents, 'agentMode:executeTool', {
        requestId,
        sessionId,
        toolCallId,
        toolName,
        input,
      })
    }
  })
}

/**
 * Show an image a tool produced in the conversation.
 *
 * Tool results are model context, so an image can only be put in front of the
 * USER over a side channel: the renderer merges these by tool call id and draws
 * them under the tool card, the same way it does with streamed tool output.
 * The image belongs to the open turn of the session whose tool produced it.
 */
export function sendToolImage(
  sessionId: string,
  toolCallId: string,
  dataUri: string,
  label: string,
): void {
  const turn = agentTurns.get(sessionId)
  if (!turn) return
  emitAgentToolImage(sessionId, turn.turnId, toolCallId, dataUri, label)
}

const DATA_URI_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** Inline a workspace image file as a data URI. */
export function workspaceFileToDataUri(files: AgentFiles, relativePath: string): string {
  const fullPath = resolveWorkspaceFile(files, relativePath)
  const mime = DATA_URI_MIME_BY_EXT[path.extname(fullPath).toLowerCase()]
  if (!mime) {
    throw new Error(`Unsupported image file type: ${relativePath}`)
  }
  return `data:${mime};base64,${fs.readFileSync(fullPath).toString('base64')}`
}

/** Where a turn's media is saved, and the folder it is served from when that is elsewhere. */
export type SessionMediaTarget =
  | { sessionRef: string; workspace: 'files'; folderId: string }
  | { sessionRef: string; workspace: 'game'; filesDir: () => Promise<string>; folderId: string }
  | { workspace: 'trial'; agentId: string; filesDir?: () => Promise<string> }

/** Where a turn's media is kept apart from its workspace, if it is. */
export function mediaFilesDirOf(target: SessionMediaTarget): (() => Promise<string>) | undefined {
  return 'filesDir' in target ? target.filesDir : undefined
}

let appMediaPath: ((url: string) => string | null) | null = null

/** How an app-folder media URL maps to its file, so a Session's copy can move it out. */
export function setAppMediaPathResolver(resolve: ((url: string) => string | null) | null): void {
  appMediaPath = resolve
}

export function trialMediaUrl(agentId: string, relativePath: string): string {
  const encoded = [agentId, ...relativePath.split('/')].map(encodeURIComponent).join('/')
  return `aipg-media://trials/${encoded}`
}

const MEDIA_URL_KEYS = ['imageUrl', 'videoUrl', 'model3dUrl'] as const

async function mediaBytes(url: string): Promise<Buffer> {
  // net.fetch resolves the custom aipg-media protocol registered in
  // main.ts (including its path-traversal protection).
  const response = await net.fetch(url)
  if (!response.ok) throw new Error(`fetch failed with status ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function moveIntoSession(url: string, target: string): Promise<void> {
  const source = appMediaPath?.(url)
  if (source && fs.existsSync(source)) {
    await moveEntry(source, target)
    return
  }
  fs.writeFileSync(target, await mediaBytes(url))
}

async function saveOne(
  entry: Record<string, unknown>,
  url: string,
  workspaceDir: string,
  sessionMedia: SessionMediaTarget | undefined,
  sessionId: string | undefined,
): Promise<{ saved: string; sessionCopy?: string; entry: Record<string, unknown> }> {
  const name = path.basename(decodeURIComponent(new URL(url).pathname)) || `media-${Date.now()}`
  const generatedDir = path.join(workspaceDir, 'generated')
  const record = (target: string): void => {
    if (sessionId) recordWorkspaceWrite(sessionId, target)
  }
  if (!sessionMedia) {
    const bytes = await mediaBytes(url)
    fs.mkdirSync(generatedDir, { recursive: true })
    const saved = path.posix.join('generated', await freeName(generatedDir, name))
    record(path.join(workspaceDir, saved))
    fs.writeFileSync(path.join(workspaceDir, saved), bytes)
    return { saved, entry }
  }
  const apart = mediaFilesDirOf(sessionMedia)
  const filesDir = apart ? await apart() : workspaceDir
  fs.mkdirSync(filesDir, { recursive: true })
  const key = MEDIA_URL_KEYS.find((candidate) => entry[candidate] === url) ?? 'imageUrl'
  if (apart && sessionMedia.workspace === 'trial') {
    const saved = await freeName(workspaceDir, name)
    record(path.join(workspaceDir, saved))
    await moveIntoSession(url, path.join(workspaceDir, saved))
    const served = await nextNumberedName(filesDir, name)
    fs.copyFileSync(path.join(workspaceDir, saved), path.join(filesDir, served))
    const servedUrl = trialMediaUrl(sessionMedia.agentId, `files/${served}`)
    return { saved, entry: { ...entry, [key]: servedUrl } }
  }
  // The Session's History still records artifacts whose files were moved away or deleted;
  // a new save must not take their names and show up as those records' files.
  const reserved =
    sessionMedia.workspace !== 'trial' && sessionMedia.sessionRef
      ? await recordedArtifactNamesIn(sessionMedia.sessionRef, filesDir)
      : undefined
  const filesName = await nextNumberedName(filesDir, name, reserved)
  const sessionCopy = path.join(filesDir, filesName)
  // Without an apart folder this IS the workspace copy (a game's own folder),
  // so its pre-state is journaled like any other workspace write; an apart copy
  // is noted as turn media, so a restore trashes it.
  record(sessionCopy)
  if (sessionId) recordJournalMedia(sessionId, [sessionCopy])
  await moveIntoSession(url, sessionCopy)
  let saved = filesName
  if (apart) {
    fs.mkdirSync(generatedDir, { recursive: true })
    const generatedReserved =
      sessionMedia.workspace !== 'trial' && sessionMedia.sessionRef
        ? await recordedArtifactNamesIn(sessionMedia.sessionRef, generatedDir)
        : undefined
    saved = path.posix.join('generated', await freeName(generatedDir, name, generatedReserved))
    record(path.join(workspaceDir, saved))
    fs.copyFileSync(sessionCopy, path.join(workspaceDir, saved))
  }
  return {
    saved,
    sessionCopy,
    entry: {
      ...entry,
      [key]:
        sessionMedia.workspace === 'trial'
          ? trialMediaUrl(sessionMedia.agentId, `files/${filesName}`)
          : sessionFolderMediaUrl(sessionMedia.sessionRef, sessionMedia.folderId, filesName),
    },
  }
}

/** Saves a tool result's media where Pi can read it and annotates the result with those paths. */
export async function saveGeneratedMediaToWorkspace(
  result: unknown,
  workspaceDir: string,
  sessionMedia?: SessionMediaTarget,
  sessionId?: string,
): Promise<unknown> {
  if (typeof result !== 'object' || result === null) return result
  const record = result as Record<string, unknown>
  if (!Array.isArray(record.images)) return result

  const savedFiles: string[] = []
  const sessionCopies: string[] = []
  const images: unknown[] = []
  for (const item of record.images) {
    const url =
      typeof item === 'object' && item !== null
        ? mediaUrlOf(item as Record<string, unknown>)
        : undefined
    if (typeof url !== 'string' || !url.startsWith('aipg-media://')) {
      images.push(item)
      continue
    }
    try {
      const done = await saveOne(
        item as Record<string, unknown>,
        url,
        workspaceDir,
        sessionMedia,
        sessionId,
      )
      workspacePaths.set(done.entry, done.saved)
      savedFiles.push(done.saved)
      if (done.sessionCopy) sessionCopies.push(done.sessionCopy)
      images.push(done.entry)
    } catch (error) {
      logger.warn(`failed to save generated media to workspace: ${error}`, LOG_SOURCE)
      images.push(item)
    }
  }
  if (savedFiles.length === 0) return result
  noteGeneratedMedia(workspaceDir, savedFiles, sessionCopies)
  return {
    ...record,
    images,
    savedFiles,
    savedFilesNote:
      'The generated media files were saved into the workspace at the paths listed in savedFiles.',
  }
}

// ── Progressive-disclosure skills ────────────────────────────────────────────
//
// Pi loads skills from directories (a SKILL.md per skill, frontmatter + body)
// and puts only name + description in the system prompt until the model opens
// one. Capabilities declare their skills as sources; they are materialised into
// an app-owned skills dir per session build.

export type SkillSource = { name: string; description: string; body: string }

/** A skill as the model sees it: a description plus a file it can read. */
export type AgentSkill = {
  name: string
  description: string
  /** Path of the SKILL.md relative to the skills root. */
  relativePath: string
  /** Full SKILL.md text (frontmatter + body), for the sandbox's copy. */
  content: string
}

/**
 * Materialise the given skills under `skillsRoot` (for host-shell mode, where
 * the model reads the real files) and return them for the sandbox, which gets
 * an in-memory copy instead. Rewritten every session build so edits to the
 * capability sources ship without stale copies lingering in userData.
 */
export function writeAgentSkills(skillsRoot: string, sources: SkillSource[]): AgentSkill[] {
  const skills: AgentSkill[] = []
  for (const skill of sources) {
    const frontmatter = [
      '---',
      `name: ${skill.name}`,
      `description: ${skill.description}`,
      '---',
      '',
    ].join('\n')
    const content = `${frontmatter}${skill.body}\n`
    try {
      const dir = path.join(skillsRoot, skill.name)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'SKILL.md'), content)
    } catch (error) {
      logger.warn(`failed to write skill '${skill.name}': ${error}`, LOG_SOURCE)
    }
    skills.push({
      name: skill.name,
      description: skill.description,
      relativePath: `${skill.name}/SKILL.md`,
      content,
    })
  }
  return skills
}

/**
 * The `<available_skills>` block for the system prompt, matching Pi's own
 * wording. Built here rather than handed to Pi's skill loader because the
 * location the model must read differs per mode: the sandbox sees the skills at
 * a mount point inside its virtual filesystem, not at their host path.
 */
export function buildSkillsPromptSection(skills: AgentSkill[], skillsRoot: string): string {
  if (skills.length === 0) return ''
  const lines = [
    'The following skills provide specialized instructions for specific tasks.',
    "Use the read tool to load a skill's file when the task matches its description.",
    '',
    '<available_skills>',
  ]
  for (const skill of skills) {
    lines.push('  <skill>')
    lines.push(`    <name>${skill.name}</name>`)
    lines.push(`    <description>${skill.description}</description>`)
    lines.push(`    <location>${joinSkillLocation(skillsRoot, skill.relativePath)}</location>`)
    lines.push('  </skill>')
  }
  lines.push('</available_skills>')
  return lines.join('\n')
}

/** Sandbox roots are POSIX; a host root keeps the platform's separator. */
function joinSkillLocation(skillsRoot: string, relativePath: string): string {
  return skillsRoot.startsWith('/')
    ? path.posix.join(skillsRoot, relativePath)
    : path.join(skillsRoot, relativePath)
}

export { resolveWorkspaceFile }

export const testables = { workspaceFileToDataUri }
