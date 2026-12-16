import { type ElectronApplication, type Page, type WebSocket, expect } from '@playwright/test'

// The Hermes dashboard opens in the OS browser. The test swaps `shell.openExternal` in main for
// a recorder, so no real browser opens on the test box, then loads the recorded URL in a window
// of the app itself: the suite installs no separate browser (see localWebBrowser.ts).

/** Record every URL main hands the OS browser from here on, instead of opening it. */
export async function captureOpenedUrls(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __e2eOpenedUrls?: string[] }).__e2eOpenedUrls = opened
    shell.openExternal = async (url: string) => {
      opened.push(url)
    }
  })
}

export async function openedUrls(electronApp: ElectronApplication): Promise<string[]> {
  return electronApp.evaluate(() => [
    ...((globalThis as { __e2eOpenedUrls?: string[] }).__e2eOpenedUrls ?? []),
  ])
}

/** Record every path main hands the OS file manager from here on, instead of opening it. */
export async function captureOpenedPaths(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __e2eOpenedPaths?: string[] }).__e2eOpenedPaths = opened
    shell.openPath = async (path: string) => {
      opened.push(path)
      return ''
    }
  })
}

export async function openedPaths(electronApp: ElectronApplication): Promise<string[]> {
  return electronApp.evaluate(() => [
    ...((globalThis as { __e2eOpenedPaths?: string[] }).__e2eOpenedPaths ?? []),
  ])
}

/** The dashboard's chat: `dashboardUrl` itself when it already names one (`/chat?resume=…`). */
function chatUrl(dashboardUrl: string): string {
  const url = new URL(dashboardUrl)
  return url.pathname === '/chat' ? url.href : `${url.origin}/chat`
}

/**
 * Load the dashboard's chat in a new window and wait for its chat terminal to send output.
 * The page answers long before the terminal works, which is what used to read as "no connection".
 */
export async function expectDashboardChatLive(
  electronApp: ElectronApplication,
  dashboardUrl: string,
  timeout: number,
): Promise<Page> {
  const pagePromise = electronApp.waitForEvent('window')
  await electronApp.evaluate(async ({ BrowserWindow }) => {
    const win = new BrowserWindow({ width: 1100, height: 800 })
    await win.loadURL('about:blank')
  })
  const page = await pagePromise
  const terminal = terminalOutput(page, timeout)
  terminal.catch(() => {})
  await page.goto(chatUrl(dashboardUrl))
  await terminal
  await expect(page.getByText('Chat disconnected.')).toHaveCount(0)
  await expect(page.getByText('Chat is reconnecting.')).toHaveCount(0)
  return page
}

/**
 * Resolves on the chat terminal's first output, listening from before the page loads. Hermes
 * reports a terminal that cannot start as one red line and a close, and control messages as JSON.
 */
function terminalOutput(page: Page, timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      clearTimeout(timer)
      page.off('websocket', onSocket)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(
      () => settle(new Error('The dashboard chat terminal sent no output')),
      timeout,
    )
    const onSocket = (socket: WebSocket) => {
      if (!socket.url().includes('/api/pty')) return
      socket.on('framereceived', ({ payload }) => {
        const text = payload.toString()
        if (text.startsWith('\r\n\x1b[31m')) {
          settle(new Error(`The dashboard chat terminal did not start: ${text.trim()}`))
        } else if (!text.trimStart().startsWith('{')) {
          settle()
        }
      })
      socket.on('close', () =>
        settle(new Error('The dashboard chat terminal closed before it sent output')),
      )
    }
    page.on('websocket', onSocket)
  })
}

export type DashboardTurnEnd = { outcome: string; endedAt?: string }

/**
 * Resolves with the next dashboard turn's `turn-summary`, which main logs to stdout when the turn
 * ends. Call it before sending the prompt; the TUI's status line is no reliable end signal, since
 * its scrollback keeps every earlier status.
 */
export function nextDashboardTurnEnd(
  electronApp: ElectronApplication,
  timeout: number,
): Promise<DashboardTurnEnd> {
  const stdout = electronApp.process().stdout
  if (!stdout) return Promise.reject(new Error('The app process has no stdout to read'))
  return new Promise((resolve, reject) => {
    let pending = ''
    const settle = (error?: Error, end?: DashboardTurnEnd) => {
      clearTimeout(timer)
      stdout.off('data', onData)
      if (error) reject(error)
      else resolve(end!)
    }
    const timer = setTimeout(
      () => settle(new Error(`No dashboard turn ended within ${timeout / 60_000} min`)),
      timeout,
    )
    const onData = (chunk: Buffer) => {
      const lines = (pending + chunk.toString()).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const json = line.match(/\[turn-summary\]: (\{.*\})/)?.[1]
        if (!json) continue
        try {
          const summary = JSON.parse(json) as DashboardTurnEnd & { origin?: string }
          if (summary.origin === 'dashboard') settle(undefined, summary)
        } catch {
          // a summary split across a log line we cannot parse; the next one still counts
        }
      }
    }
    stdout.on('data', onData)
  })
}

/**
 * Type a prompt into the dashboard chat's terminal and submit it, as a user at the keyboard does.
 * The terminal runs in screen-reader mode, so the TUI's status line is readable text: keys typed
 * before it says "ready" are lost, and "running…" or the interrupt hint shows the turn took it.
 */
export async function sendDashboardPrompt(page: Page, prompt: string): Promise<void> {
  const terminal = page.getByRole('region', { name: 'Chat terminal' })
  await expect(
    terminal.getByText(/\bready\b/).last(),
    'the dashboard chat should be ready for a prompt',
  ).toBeAttached({ timeout: 120_000 })
  await terminal.getByRole('textbox', { name: 'Terminal input' }).focus()
  await page.keyboard.type(prompt)
  await page.keyboard.press('Enter')
  // "running…" lasts only until the first event; the interrupt hint stays for the whole turn.
  await expect(
    terminal.getByText(/running…|Ctrl\+C to interrupt/).last(),
    'the dashboard chat should start a turn on the prompt',
  ).toBeAttached({ timeout: 60_000 })
}
