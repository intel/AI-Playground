import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { atomicWriteText, makeWriteChains } = await import('../../persist/fsJsonStore')

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe('atomicWriteText', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function heldFile(): Promise<{ dir: string; file: string }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-write-'))
    const file = path.join(dir, 'file.json')
    await fs.writeFile(file, 'old', 'utf8')
    return { dir, file }
  }

  it('retries while Windows reports the target as held open, then replaces it', async () => {
    const { dir, file } = await heldFile()
    const rename = fs.rename.bind(fs)
    const spy = vi
      .spyOn(fs, 'rename')
      .mockRejectedValueOnce(errno('EPERM'))
      .mockRejectedValueOnce(errno('EBUSY'))
      .mockImplementation(rename)
    const wait = vi.fn(async () => {})

    await atomicWriteText(file, 'new', wait)

    expect(spy).toHaveBeenCalledTimes(3)
    expect(wait).toHaveBeenCalledTimes(2)
    expect(await fs.readFile(file, 'utf8')).toBe('new')
    expect(await fs.readdir(dir)).toEqual(['file.json'])
  })

  it('gives up on a lasting lock, keeping the old file and removing the temp file', async () => {
    const { dir, file } = await heldFile()
    vi.spyOn(fs, 'rename').mockRejectedValue(errno('EPERM'))

    await expect(atomicWriteText(file, 'new', async () => {})).rejects.toThrow('EPERM')

    expect(await fs.readFile(file, 'utf8')).toBe('old')
    expect(await fs.readdir(dir)).toEqual(['file.json'])
  })

  it('fails at once on an error a retry cannot fix, removing the temp file', async () => {
    const { dir, file } = await heldFile()
    const spy = vi.spyOn(fs, 'rename').mockRejectedValue(errno('ENOENT'))
    const wait = vi.fn(async () => {})

    await expect(atomicWriteText(file, 'new', wait)).rejects.toThrow('ENOENT')

    expect(spy).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
    expect(await fs.readdir(dir)).toEqual(['file.json'])
  })
})

describe('makeWriteChains', () => {
  it('prunes a settled key so the map does not grow without bound', async () => {
    const chains = makeWriteChains()
    await chains.serialize('a', async () => 'ok')
    expect(chains.pendingCountForTest()).toBe(0)
  })

  it('keeps a key while a later write is still in flight, then prunes', async () => {
    const chains = makeWriteChains()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = chains.serialize('a', async () => held)
    expect(chains.pendingCountForTest()).toBe(1)
    const second = chains.serialize('a', async () => 'done')
    expect(chains.pendingCountForTest()).toBe(1)
    release()
    await first
    await second
    expect(chains.pendingCountForTest()).toBe(0)
  })

  it('prunes after a rejected run without leaving an unhandled rejection', async () => {
    const chains = makeWriteChains()
    await expect(
      chains.serialize('a', async () => {
        throw new Error('nope')
      }),
    ).rejects.toThrow('nope')
    expect(chains.pendingCountForTest()).toBe(0)
  })

  it('drains every chain with pending work, in order, and settles only after it', async () => {
    const chains = makeWriteChains()
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    void chains.serialize('a', async () => {
      await held
      order.push('a1')
    })
    void chains.serialize('b', async () => {
      order.push('b1')
    })
    void chains.serialize('a', async () => {
      order.push('a2')
    })

    let drained = false
    const draining = chains.drainAll().then(() => {
      drained = true
    })
    expect(drained).toBe(false)

    release()
    await draining
    expect(order).toEqual(['b1', 'a1', 'a2'])
    expect(drained).toBe(true)
    expect(chains.pendingCountForTest()).toBe(0)
  })
})
