import { describe, expect, it, vi } from 'vitest'
import {
  CRASH_RELOAD_WINDOW_MS,
  createRendererCrashRecovery,
} from '../../kernel/rendererCrashRecovery'

const RELOAD = 0
const QUIT = 1

function recovery(answer = RELOAD) {
  let now = 1_000_000
  let answerDialog: () => void = () => {}
  const deps = {
    now: () => now,
    settleWindowPage: vi.fn(),
    reload: vi.fn(),
    quit: vi.fn(),
    logPath: '/logs',
    showMessageBox: vi.fn(
      () =>
        new Promise<{ response: number }>(
          (resolve) => (answerDialog = () => resolve({ response: answer })),
        ),
    ),
  }
  return {
    deps,
    advance: (ms: number) => (now += ms),
    answer: async () => {
      answerDialog()
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    ...createRendererCrashRecovery(deps),
  }
}

describe('renderer crash recovery', () => {
  it('settles the dead page’s requests, then reloads the window', () => {
    const { deps, onRendererGone } = recovery()

    expect(onRendererGone('crashed')).toBe('reload')

    expect(deps.settleWindowPage).toHaveBeenCalledWith('The app window crashed')
    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(deps.showMessageBox).not.toHaveBeenCalled()
    expect(deps.settleWindowPage.mock.invocationCallOrder[0]).toBeLessThan(
      deps.reload.mock.invocationCallOrder[0],
    )
  })

  it('asks instead of reloading again when the reloaded window crashes within the window', () => {
    const { deps, advance, onRendererGone } = recovery()
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS - 1)

    expect(onRendererGone('oom')).toBe('ask')

    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(deps.showMessageBox).toHaveBeenCalledTimes(1)
    expect(deps.settleWindowPage).toHaveBeenCalledTimes(2)
  })

  it('reloads again once the last reload is long enough ago', () => {
    const { deps, advance, onRendererGone } = recovery()
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS)

    expect(onRendererGone('crashed')).toBe('reload')
    expect(deps.reload).toHaveBeenCalledTimes(2)
  })

  it('counts a reload the user chose, so a crash right after it asks again', async () => {
    const { deps, advance, answer, onRendererGone } = recovery(RELOAD)
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS / 2)
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS / 2)
    await answer()
    expect(deps.reload).toHaveBeenCalledTimes(2)

    advance(CRASH_RELOAD_WINDOW_MS / 2)

    expect(onRendererGone('crashed')).toBe('ask')
  })

  it('never reloads on its own a page that cannot start', () => {
    const { deps, onRendererGone } = recovery()

    expect(onRendererGone('launch-failed')).toBe('ask')
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('quits when the user answers Quit', async () => {
    const { deps, answer, onRendererGone } = recovery(QUIT)
    onRendererGone('integrity-failure')

    await answer()

    expect(deps.quit).toHaveBeenCalledTimes(1)
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('shows one question at a time', () => {
    const { deps, onRendererGone } = recovery()
    onRendererGone('launch-failed')
    onRendererGone('launch-failed')

    expect(deps.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('tells the reloaded page once, and only after a reload', async () => {
    const { answer, onRendererGone, takeCrashRecoveryNotice } = recovery(RELOAD)
    expect(takeCrashRecoveryNotice()).toBe(false)

    onRendererGone('oom')
    expect(takeCrashRecoveryNotice()).toBe(true)
    expect(takeCrashRecoveryNotice()).toBe(false)

    onRendererGone('crashed')
    expect(takeCrashRecoveryNotice()).toBe(false)
    await answer()
    expect(takeCrashRecoveryNotice()).toBe(true)
  })

  it('leaves a renderer that exited cleanly alone', () => {
    const { deps, onRendererGone } = recovery()

    expect(onRendererGone('clean-exit')).toBe('ignore')

    expect(deps.settleWindowPage).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.showMessageBox).not.toHaveBeenCalled()
  })
})
