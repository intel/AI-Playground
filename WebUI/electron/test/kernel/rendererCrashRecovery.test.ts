import { describe, expect, it, vi } from 'vitest'
import {
  CRASH_RELOAD_WINDOW_MS,
  createRendererCrashRecovery,
} from '../../kernel/rendererCrashRecovery'

function recovery(start = 1_000_000) {
  let now = start
  const deps = {
    now: () => now,
    settleRendererRequests: vi.fn(),
    reload: vi.fn(),
    ask: vi.fn(),
  }
  return {
    deps,
    advance: (ms: number) => (now += ms),
    ...createRendererCrashRecovery(deps),
  }
}

describe('renderer crash recovery', () => {
  it('settles the dead page’s requests, then reloads the window', () => {
    const { deps, onRendererGone } = recovery()

    expect(onRendererGone('crashed')).toBe('reload')

    expect(deps.settleRendererRequests).toHaveBeenCalledWith('The app window crashed')
    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(deps.ask).not.toHaveBeenCalled()
    expect(deps.settleRendererRequests.mock.invocationCallOrder[0]).toBeLessThan(
      deps.reload.mock.invocationCallOrder[0],
    )
  })

  it('asks instead of reloading again when the reloaded window crashes within the window', () => {
    const { deps, advance, onRendererGone } = recovery()
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS - 1)

    expect(onRendererGone('oom')).toBe('ask')

    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(deps.ask).toHaveBeenCalledWith('oom')
    expect(deps.settleRendererRequests).toHaveBeenCalledTimes(2)
  })

  it('reloads again once the last automatic reload is long enough ago', () => {
    const { deps, advance, onRendererGone } = recovery()
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS)

    expect(onRendererGone('crashed')).toBe('reload')
    expect(deps.reload).toHaveBeenCalledTimes(2)
  })

  it('measures the loop from the last automatic reload, not from the last crash', () => {
    const { deps, advance, onRendererGone } = recovery()
    onRendererGone('crashed')
    advance(CRASH_RELOAD_WINDOW_MS / 2)
    expect(onRendererGone('crashed')).toBe('ask')
    advance(CRASH_RELOAD_WINDOW_MS / 2)

    expect(onRendererGone('crashed')).toBe('reload')
    expect(deps.reload).toHaveBeenCalledTimes(2)
  })

  it('hands the reloaded page the crash reason once', () => {
    const { onRendererGone, takeReloadNotice } = recovery()
    expect(takeReloadNotice()).toBeNull()

    onRendererGone('oom')

    expect(takeReloadNotice()).toBe('oom')
    expect(takeReloadNotice()).toBeNull()
  })

  it('gives a notice for a reload the user chose, but none while only asking', () => {
    const { deps, onRendererGone, reloadChosen, takeReloadNotice } = recovery()
    onRendererGone('crashed')
    takeReloadNotice()
    onRendererGone('crashed')
    expect(takeReloadNotice()).toBeNull()

    reloadChosen('crashed')

    expect(deps.reload).toHaveBeenCalledTimes(2)
    expect(takeReloadNotice()).toBe('crashed')
  })

  it('leaves a renderer that exited cleanly alone', () => {
    const { deps, onRendererGone } = recovery()

    expect(onRendererGone('clean-exit')).toBe('ignore')

    expect(deps.settleRendererRequests).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.ask).not.toHaveBeenCalled()
  })
})
