import fs from 'node:fs/promises'
import path from 'node:path'
import type { ChannelKind } from '@/assets/js/store/channels/types'
import {
  CHANNEL_MEDIA_EXTENSIONS,
  channelMediaKind,
  type ChannelMediaKind,
} from '@/lib/channelMediaKind'
import type { Render3dThumbnailResult } from '@/types/chatRequests'
import { askRenderer } from '../chat/chatAsk.ts'
import { appLoggerInstance } from '../observability/logger.ts'
import { agentFileRoot, type AgentFiles } from './workspaceAttachments.ts'

export type ChannelMedia = {
  kind: Exclude<ChannelMediaKind, 'model3d'> | 'document'
  base64: string
  filename: string
}

const MB = 1024 * 1024

/** The largest upload each channel accepts (Telegram's bot API caps uploads at 50 MB). */
const UPLOAD_LIMIT_BYTES: Record<ChannelKind, number> = {
  telegram: 50 * MB,
  slack: 1024 * MB,
  'local-web': 50 * MB,
}

/** A document, or any file a turn created, is sent up to this size, which every channel accepts. */
export const DOCUMENT_LIMIT_BYTES = 10 * MB

/** At most this many files a turn created are sent after its reply; the rest stay on the computer. */
const TURN_FILES_MAX = 10

/** Folders whose files are tooling, caches or the user's own uploads, never a turn's result. */
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__'])

const KIND_LABELS: Partial<Record<ChannelMediaKind, string>> = { model3d: '3D model' }

export function allowedAttachmentExtensions(): string {
  const shown = Object.entries(CHANNEL_MEDIA_EXTENSIONS)
    .map(
      ([kind, extensions]) =>
        `${KIND_LABELS[kind as ChannelMediaKind] ?? kind}: ${extensions.join(', ')}`,
    )
    .join('; ')
  return `${shown}; any other file up to ${DOCUMENT_LIMIT_BYTES / MB} MB as a document`
}

/** A channel photo of a `.glb`, rendered by the window like the Chat turn's, named `<model>.jpg`. */
async function model3dScreenshot(model: Buffer, filename: string): Promise<ChannelMedia> {
  const { base64 } = await askRenderer<Render3dThumbnailResult>({
    kind: 'render-3d-thumbnail',
    modelBase64: model.toString('base64'),
  })
  const name = `${path.basename(filename, path.extname(filename))}.jpg`
  return { kind: 'photo', base64, filename: name }
}

/** What a file is sent to a channel as; a 3D model goes as its screenshot, then the file as a document. */
export async function channelMediaOf(file: string): Promise<ChannelMedia[]> {
  const kind = channelMediaKind(file)
  const bytes = await fs.readFile(file)
  const base64 = bytes.toString('base64')
  const filename = path.basename(file)
  if (!kind) return [{ kind: 'document', base64, filename }]
  if (kind !== 'model3d') return [{ kind, base64, filename }]
  const document: ChannelMedia = { kind: 'document', base64, filename }
  try {
    return [await model3dScreenshot(bytes, filename), document]
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    appLoggerInstance.warn(`3D screenshot not rendered: ${reason}`, 'notifier')
    return [document]
  }
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function realPath(file: string): Promise<string | null> {
  return fs.realpath(file).catch(() => null)
}

type Checked = { file: string } | { problem: string }

async function check(files: AgentFiles, ref: string, channel: ChannelKind): Promise<Checked> {
  const kind = channelMediaKind(ref)
  const located = agentFileRoot(files, ref)
  const root = (await realPath(located.root)) ?? path.resolve(located.root)
  const file = path.resolve(root, located.relative)
  if (!isInside(root, file)) return { problem: 'outside the workspace' }
  const real = await realPath(file)
  if (!real) return { problem: 'file not found' }
  if (!isInside(root, real)) return { problem: 'outside the workspace' }
  const stat = await fs.stat(real)
  if (!stat.isFile()) return { problem: 'file not found' }
  // The platform refuses an oversized 3D file at send time; its screenshot still goes.
  const limit = kind ? UPLOAD_LIMIT_BYTES[channel] : DOCUMENT_LIMIT_BYTES
  if (kind !== 'model3d' && stat.size > limit) {
    return { problem: `larger than the ${limit / MB} MB ${channel} allows` }
  }
  return { file: real }
}

/** Nothing is read until every attachment passes its checks. */
export async function readAttachments(
  files: AgentFiles,
  refs: string[],
  channel: ChannelKind,
): Promise<{ media: ChannelMedia[] } | { error: string }> {
  const checked = await Promise.all(refs.map((ref) => check(files, ref, channel)))
  const problems = checked.flatMap((result, index) =>
    'problem' in result ? [`${refs[index]}: ${result.problem}`] : [],
  )
  if (problems.length > 0) {
    return {
      error: `${problems.join('; ')}. Allowed attachments: ${allowedAttachmentExtensions()}`,
    }
  }
  const media = await Promise.all(
    checked.map((result) => channelMediaOf((result as { file: string }).file)),
  )
  return { media: media.flat() }
}

function skipped(workspaceDir: string, file: string): boolean {
  const relative = path.relative(workspaceDir, file)
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  const parts = inside ? relative.split(path.sep) : [path.basename(file)]
  if (inside && parts[0] === 'attachments') return true
  return parts.some((part) => part.startsWith('.') || SKIPPED_FOLDERS.has(part))
}

/** Which of the files a turn created go to its Channel after the reply, in the order made. */
export async function turnFilesToSend(
  workspaceDir: string,
  created: readonly string[],
  alreadySent: ReadonlySet<string>,
): Promise<string[]> {
  const root = (await realPath(workspaceDir)) ?? path.resolve(workspaceDir)
  const sent = new Set(
    await Promise.all([...alreadySent].map(async (file) => (await realPath(file)) ?? file)),
  )
  const picked: string[] = []
  for (const file of created) {
    if (sent.has(file) || skipped(root, file)) continue
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || stat.size === 0) continue
    if (stat.size > DOCUMENT_LIMIT_BYTES) {
      const limit = DOCUMENT_LIMIT_BYTES / MB
      appLoggerInstance.info(`${file} not sent to the Channel: over ${limit} MB`, 'notifier')
      continue
    }
    picked.push(file)
  }
  if (picked.length > TURN_FILES_MAX) {
    appLoggerInstance.info(
      `${picked.length - TURN_FILES_MAX} created files not sent: over ${TURN_FILES_MAX}`,
      'notifier',
    )
  }
  return picked.slice(0, TURN_FILES_MAX)
}
