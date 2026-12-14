export type RendererGoneReason =
  | 'clean-exit'
  | 'abnormal-exit'
  | 'killed'
  | 'crashed'
  | 'oom'
  | 'launch-failed'
  | 'integrity-failure'
  | 'memory-eviction'

export type RendererCrashAction = 'ignore' | 'reload' | 'ask'

export type RendererCrashRecoveryDeps = {
  now: () => number
  /** Settles every request main sent to the page that is gone; none of them can be answered now. */
  settleRendererRequests: (reason: string) => void
  reload: () => void
  /** Called instead of reloading when the window crashed again soon after an automatic reload. */
  ask: (reason: RendererGoneReason) => void
}

/** A second crash within this long of an automatic reload is a loop, not bad luck. */
export const CRASH_RELOAD_WINDOW_MS = 60_000

/**
 * Reloads a window whose renderer died, so the Session it showed resumes from the kernel
 * snapshot: turns run in main, and only a live page can save what they produce.
 */
export function createRendererCrashRecovery(deps: RendererCrashRecoveryDeps) {
  let lastReloadAt: number | null = null
  let reloadNotice: RendererGoneReason | null = null

  function reload(reason: RendererGoneReason): void {
    reloadNotice = reason
    deps.reload()
  }

  function decide(reason: RendererGoneReason): RendererCrashAction {
    if (reason === 'clean-exit') return 'ignore'
    const now = deps.now()
    if (lastReloadAt !== null && now - lastReloadAt < CRASH_RELOAD_WINDOW_MS) return 'ask'
    lastReloadAt = now
    return 'reload'
  }

  return {
    onRendererGone(reason: RendererGoneReason): RendererCrashAction {
      const action = decide(reason)
      if (action === 'ignore') return action
      deps.settleRendererRequests('The app window crashed')
      if (action === 'reload') reload(reason)
      else deps.ask(reason)
      return action
    },
    /** The user answered the question after a repeated crash with Reload. */
    reloadChosen: reload,
    /** Why the page was last reloaded after a crash, once, so a manual reload gets no notice. */
    takeReloadNotice(): RendererGoneReason | null {
      const notice = reloadNotice
      reloadNotice = null
      return notice
    },
  }
}
