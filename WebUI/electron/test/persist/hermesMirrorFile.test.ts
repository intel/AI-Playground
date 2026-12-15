import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ root: '' }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getHermesMirrorFile: () => path.join(dirs.root, 'hermes-mirror.json'),
}))
vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const mirror = await import('../../persist/hermesMirrorFile')

beforeEach(async () => {
  dirs.root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-hermes-mirror-'))
  mirror.resetHermesMirrorFileForTest()
})

afterEach(async () => {
  await fs.rm(dirs.root, { recursive: true, force: true })
})

describe('hermes-mirror.json', () => {
  it("keeps each session's watermark and its turns' prompt rows side by side", async () => {
    await mirror.writeHermesWatermark('s1', 4)
    await mirror.writeHermesTurnRow('s1', 't1', 3)
    await mirror.writeHermesWatermark('s1', 9)
    expect(await mirror.readHermesWatermark('s1')).toBe(9)
    expect(await mirror.readHermesTurnRow('s1', 't1')).toBe(3)
  })

  it('forgets the prompt rows of rewound turns only', async () => {
    await mirror.writeHermesTurnRow('s1', 't1', 3)
    await mirror.writeHermesTurnRow('s1', 't2', 7)
    await mirror.forgetHermesTurnRows('s1', ['t2'])
    expect(await mirror.readHermesTurnRow('s1', 't1')).toBe(3)
    expect(await mirror.readHermesTurnRow('s1', 't2')).toBeUndefined()
  })

  it('reads a file written before turn rows were kept', async () => {
    await fs.writeFile(
      path.join(dirs.root, 'hermes-mirror.json'),
      JSON.stringify({ schemaVersion: 1, watermarks: { s1: 5 } }),
    )
    expect(await mirror.readHermesWatermark('s1')).toBe(5)
    expect(await mirror.readHermesTurnRow('s1', 't1')).toBeUndefined()
  })
})
