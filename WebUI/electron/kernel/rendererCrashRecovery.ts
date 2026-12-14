import type { MessageBoxOptions, MessageBoxReturnValue, RenderProcessGoneDetails } from 'electron'

export type RendererGoneReason = RenderProcessGoneDetails['reason']

export type RendererCrashAction = 'ignore' | 'reload' | 'ask'

export type RendererCrashRecoveryDeps = {
  now: () => number
  /** Settles every request main sent to the page that is gone; none of them can be answered now. */
  settleWindowPage: (reason: string) => void
  reload: () => void
  showMessageBox: (options: MessageBoxOptions) => Promise<Pick<MessageBoxReturnValue, 'response'>>
  quit: () => void
  logPath: string
}

/** A second crash within this long of a reload is a loop, not bad luck. */
export const CRASH_RELOAD_WINDOW_MS = 60_000

/** The page cannot come back by reloading it; only the user can say whether to try. */
const UNRECOVERABLE: ReadonlySet<RendererGoneReason> = new Set([
  'launch-failed',
  'integrity-failure',
])

const RELOAD = 0

/**
 * Reloads a window whose renderer died, so the Session it showed resumes from the kernel
 * snapshot: turns run in main, and only a live page can save what they produce.
 */
export function createRendererCrashRecovery(deps: RendererCrashRecoveryDeps) {
  let lastReloadAt: number | null = null
  let reloadNotice = false
  let asking = false

  function reload(): void {
    lastReloadAt = deps.now()
    reloadNotice = true
    deps.reload()
  }

  function decide(reason: RendererGoneReason): RendererCrashAction {
    if (reason === 'clean-exit') return 'ignore'
    if (UNRECOVERABLE.has(reason)) return 'ask'
    if (lastReloadAt !== null && deps.now() - lastReloadAt < CRASH_RELOAD_WINDOW_MS) return 'ask'
    return 'reload'
  }

  async function ask(reason: RendererGoneReason): Promise<void> {
    if (asking) return
    asking = true
    try {
      const { response } = await deps.showMessageBox({
        type: 'error',
        title: 'AI Playground — Renderer Crashed',
        message: UNRECOVERABLE.has(reason)
          ? 'The application window could not be started.'
          : 'The application window crashed again shortly after it was reloaded.',
        detail: `Reason: ${reason}\n\nCheck logs for details:\n${deps.logPath}`,
        buttons: ['Reload', 'Quit'],
        defaultId: RELOAD,
        cancelId: RELOAD,
        noLink: true,
      })
      if (response === RELOAD) reload()
      else deps.quit()
    } finally {
      asking = false
    }
  }

  return {
    onRendererGone(reason: RendererGoneReason): RendererCrashAction {
      const action = decide(reason)
      if (action === 'ignore') return action
      deps.settleWindowPage('The app window crashed')
      if (action === 'reload') reload()
      else void ask(reason)
      return action
    },
    /** Whether the page was reloaded after a crash, once, so a manual reload gets no notice. */
    takeCrashRecoveryNotice(): boolean {
      const notice = reloadNotice
      reloadNotice = false
      return notice
    },
  }
}
