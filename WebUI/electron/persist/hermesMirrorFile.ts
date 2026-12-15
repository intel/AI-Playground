import { getHermesMirrorFile } from './userDataPaths.ts'
import { atomicWriteJson, makeWriteChains, readJson } from './fsJsonStore'

// `AI-Playground/hermes-mirror.json`: per Hermes harness session, the id of the last transcript
// row already in its AIPG Session, so nothing is mirrored twice; and per AIPG turn, the row of
// the prompt it opened with, which a rewind of that turn cuts back to.

const LOG_SCOPE = 'hermes-mirror'
const FILE_CHAIN = 'file'
const { serialize, clear: clearChains } = makeWriteChains()

type RowIds = Record<string, number>
type MirrorFile = { watermarks: RowIds; turnRows: Record<string, RowIds> }

const rowIds = (value: unknown): RowIds =>
  value && typeof value === 'object'
    ? Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, number] =>
          Number.isInteger(entry[1]),
        ),
      )
    : {}

async function readMirrorFile(): Promise<MirrorFile> {
  const read = await readJson(getHermesMirrorFile(), LOG_SCOPE)
  if (read.status !== 'ok') return { watermarks: {}, turnRows: {} }
  const value = read.value as { watermarks?: unknown; turnRows?: unknown }
  const turnRows =
    value.turnRows && typeof value.turnRows === 'object'
      ? Object.fromEntries(
          Object.entries(value.turnRows).map(([sessionId, rows]) => [sessionId, rowIds(rows)]),
        )
      : {}
  return { watermarks: rowIds(value.watermarks), turnRows }
}

function writeMirrorFile(file: MirrorFile): Promise<void> {
  return atomicWriteJson(getHermesMirrorFile(), { schemaVersion: 1, ...file })
}

/** The last mirrored row id, or undefined when this session was never mirrored. */
export async function readHermesWatermark(sessionId: string): Promise<number | undefined> {
  return (await readMirrorFile()).watermarks[sessionId]
}

/** Moves forward only: a slower writer can never put an older watermark back. */
export function writeHermesWatermark(sessionId: string, rowId: number): Promise<void> {
  return serialize(FILE_CHAIN, async () => {
    const file = await readMirrorFile()
    if ((file.watermarks[sessionId] ?? -1) >= rowId) return
    file.watermarks[sessionId] = rowId
    await writeMirrorFile(file)
  })
}

/** Recorded for a turn until Hermes accepted its prompt: it has nothing in Hermes to rewind. */
export const HERMES_PROMPT_NOT_SENT = 0

/**
 * The transcript row an AIPG turn's prompt was stored as, when it was recorded, or
 * {@link HERMES_PROMPT_NOT_SENT}.
 */
export async function readHermesTurnRow(
  sessionId: string,
  turnId: string,
): Promise<number | undefined> {
  return (await readMirrorFile()).turnRows[sessionId]?.[turnId]
}

export function writeHermesTurnRow(
  sessionId: string,
  turnId: string,
  rowId: number,
): Promise<void> {
  return serialize(FILE_CHAIN, async () => {
    const file = await readMirrorFile()
    file.turnRows[sessionId] = { ...file.turnRows[sessionId], [turnId]: rowId }
    await writeMirrorFile(file)
  })
}

export function forgetHermesTurnRows(sessionId: string, turnIds: Iterable<string>): Promise<void> {
  return serialize(FILE_CHAIN, async () => {
    const file = await readMirrorFile()
    const rows = file.turnRows[sessionId]
    if (!rows) return
    for (const turnId of turnIds) delete rows[turnId]
    if (Object.keys(rows).length === 0) delete file.turnRows[sessionId]
    await writeMirrorFile(file)
  })
}

export function resetHermesMirrorFileForTest(): void {
  clearChains()
}
