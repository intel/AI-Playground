import path from 'node:path'
import { documentsLine, type DocumentAccess } from '../sessionDocuments.ts'
import {
  attachmentsSeenBy,
  withAttachmentReferences,
  type AttachmentsFolder,
} from '../workspaceAttachments.ts'

/**
 * The `input` of a Hermes run. Hermes has no sandbox, so a Session's `@/attachments/…` has to
 * name their real folder, and — as on a Pi turn — the Session's documents ride on the message.
 * Its own file tools reach that folder, so the documents are listed even without `rag`.
 */
export function hermesRunInput(
  prompt: string,
  attachments: AttachmentsFolder,
  access: DocumentAccess,
): string {
  const seen = attachmentsSeenBy(attachments, true)
  const input = [withAttachmentReferences(prompt, seen), documentsLine(seen, access)]
    .filter(Boolean)
    .join('\n\n')
  return nativeSeparators(input, seen, attachments)
}

/**
 * Windows paths with backslashes: models copy `C:/…` as `/C:/…`, which Hermes' file and image
 * tools resolve to a path that does not exist. Attachments sit flat in their folder, so only the
 * folder prefix changes.
 */
function nativeSeparators(
  input: string,
  seen: AttachmentsFolder,
  stored: AttachmentsFolder,
): string {
  if (path.sep === '/' || seen.reference === stored.reference) return input
  return input.split(`${seen.reference}/`).join(`${path.resolve(stored.dir)}${path.sep}`)
}
