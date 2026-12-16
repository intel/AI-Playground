// Real-browser driver for the Channels "LAN chat" served page. It loads the
// served page in an actual browser and drives its own JavaScript — the login form,
// the `EventSource('/api/events')` subscription, the `#send` handler POSTing
// `/api/chat`, and the reply/media rendering. That is the "I typed something in the
// browser and nothing happened" surface, exercised through the same Python transport
// (password login → session cookie → SSE) a LAN browser would use.
//
// We open the page in a fresh Electron BrowserWindow of the app under test
// rather than a separately-launched Chromium: the e2e suite only ever installs
// the Electron binary (never `npx playwright install`), so `chromium.launch()`
// isn't available — but the running app's Chromium loads the plain HTTP page
// exactly as a user's browser would (fetch + EventSource + same-origin cookies).

import { type ElectronApplication, type Locator, type Page, expect, test } from '@playwright/test'
import type { AppDriver } from './appDriver'
import { ChannelsPage } from './pages/ChannelsPage'

/** Open the served page in a new BrowserWindow and sign in through the real DOM.
 *  Resolves with the window's Page once the chat screen is up and the SSE stream
 *  reports connected. */
export async function openLocalWebChat(
  electronApp: ElectronApplication,
  baseUrl: string,
  password: string,
): Promise<Page> {
  const pagePromise = electronApp.waitForEvent('window')
  await electronApp.evaluate(async ({ BrowserWindow }, url) => {
    const win = new BrowserWindow({
      width: 480,
      height: 820,
      // Keep timers/EventSource running even if the window isn't focused, so the
      // SSE reply isn't throttled while the test drives the main window.
      webPreferences: { backgroundThrottling: false },
    })
    await win.loadURL(url)
  }, baseUrl)

  const page = await pagePromise
  page.on('pageerror', (err) => console.error(`[local-web page:error] ${err.message}`))
  await signInAndAwaitChat(page, password)
  return page
}

/**
 * Sign in (when the login form is showing) and wait until the chat screen is live,
 * then arm the prompt auto-confirm handler. Split from `openLocalWebChat` so the
 * page can also be driven without standing up the whole Electron app.
 */
export async function signInAndAwaitChat(page: Page, password: string): Promise<void> {
  // The page settles on one of two screens: the login form (fresh) or straight
  // to chat when a prior window's session cookie still authenticates (Electron
  // BrowserWindows share the default session). Both screens are always in the
  // DOM (one is hidden), so wait for whichever became visible — a locator
  // matching both would be a strict-mode violation.
  const passwordField = page.getByLabel('Password')
  await expect
    .poll(async () => (await passwordField.isVisible()) || (await composer(page).isVisible()), {
      timeout: 15_000,
    })
    .toBe(true)

  // Only sign in when the login form is actually showing.
  if (await passwordField.isVisible()) {
    await passwordField.fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
  }

  // A live session swaps to the chat screen and opens the SSE stream, which posts
  // the "Connected" system line. Failure here means the page JS never
  // established the session/stream — exactly the silent break we're guarding.
  await expect(composer(page)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Connected', { exact: false })).toBeVisible({ timeout: 15_000 })

  // Auto-confirm any in-channel prompt that appears mid-turn (e.g. a model-
  // download approval renders as a button group) so a turn that needs one still
  // completes — the DOM analogue of a user tapping "Confirm". Registered once per
  // page rather than per send so handlers don't stack. The page retires a prompt's
  // buttons once tapped, which is also what lets Playwright's post-handler
  // "overlay is gone" check pass.
  await resumeAutoConfirm(page)
}

/** Tap the first button of any prompt that appears, as `signInAndAwaitChat` arms it. */
export async function resumeAutoConfirm(page: Page): Promise<void> {
  await page.addLocatorHandler(promptButtons(page).first(), async (btn) => {
    await btn.click()
  })
}

/** Stop auto-tapping prompts, for a test that taps a keyboard's buttons itself (`/agents`). */
export async function pauseAutoConfirm(page: Page): Promise<void> {
  await page.removeLocatorHandler(promptButtons(page).first())
}

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message' })

/** Buttons of any interactive prompt still awaiting an answer. */
const promptButtons = (page: Page) =>
  page.getByRole('group', { name: 'Choose an option' }).getByRole('button')

/** Settled bot replies. The in-flight draft and the typing placeholder carry
 *  different accessible names, so this counts only finished messages. */
export function settledBotBubbles(page: Page) {
  return page.getByRole('article', { name: 'AI Playground response', exact: true })
}

/** Replies still streaming. */
export function draftBubbles(page: Page) {
  return page.getByRole('article', { name: 'AI Playground draft', exact: true })
}

/** Messages the user sent, optionally filtered to those containing `text`. */
export function userMessages(page: Page, text?: string) {
  const messages = page.getByRole('article', { name: 'Your message', exact: true })
  return text ? messages.filter({ hasText: text }) : messages
}

/** Messages from agent sessions (Notifications and replies to Answers), optionally containing `text`. */
export function agentMessages(page: Page, text?: string) {
  const messages = page.getByRole('article', { name: 'Agent message', exact: true })
  return text ? messages.filter({ hasText: text }) : messages
}

/**
 * Answer an agent message the way a user does: tap its Answer button, check the
 * composer now names where the message goes, and send `text`.
 */
export async function answerAgentMessage(page: Page, message: Locator, text: string) {
  const target = page.getByRole('status', { name: 'Answer target' })
  await message.getByRole('button', { name: 'Answer' }).click()
  await expect(target).toContainText('Replying to')
  await sendMessage(page, text)
  await expect(target).toBeHidden()
}

/** Agent messages the page shows as replies to the message that said `quoted`. */
export function agentRepliesTo(page: Page, quoted: string) {
  return agentMessages(page).filter({
    has: page.getByRole('note', { name: 'In reply to' }).filter({ hasText: quoted }),
  })
}

/** Images generated by the agent and rendered inline in the log (bot `photo` events). */
export function lanImages(page: Page) {
  return page.locator('#log img.inline')
}

/** Videos generated by the agent and rendered inline in the log (bot `video` events). */
export function lanVideos(page: Page) {
  return page.locator('#log video.inline')
}

/** Audio clips the agent sent, rendered inline in the log (bot `audio` events). */
export function lanAudio(page: Page) {
  return page.locator('#log audio.inline')
}

/**
 * Stand up the LAN chat Channel: install the backends and Channels (skipping when this product
 * mode has no Channels), configure and start the served page, and turn the master switch on.
 */
export async function bringUpLanChat(
  app: AppDriver,
  window: Page,
  opts: { port: number; password: string },
): Promise<void> {
  await app.installAllBackends()

  const channelsAvailable = await app.ensureChannelsBackendInstalled()
  test.skip(!channelsAvailable, 'The Channels backend is not available in this product mode')

  const channelSetup = new ChannelsPage(window)
  await test.step('Set up the local web chat channel and turn the agent on', async () => {
    await channelSetup.open()
    await channelSetup.configureLocalWeb(opts)
    await channelSetup.finishSetup()
    await channelSetup.ensureMasterOn()
  })
}

/** Type into the composer and click send. Fire-and-forget: the caller decides
 *  what to await (a reply, a repaint, a specific bubble). */
export async function sendMessage(page: Page, text: string): Promise<void> {
  await composer(page).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

/**
 * Send a message/command and resolve once a *new* settled reply has rendered. Waits on
 * the (before+1)th "AI Playground response" via a web-first assertion — deliberately NOT a
 * bare `.count()` poll: a settled response only appears after the reply finished
 * streaming (the live draft carries a different name), and a web-first assertion is what
 * lets Playwright run the `addLocatorHandler` auto-confirm mid-wait. A `.count()` poll
 * would never trigger it, so a turn that puts up a keyboard (a tool step, a model-
 * download approval) would stall forever waiting on a tap that never happens.
 *
 * Only for turns that leave the log intact: a command that repaints the page
 * (`/new`, `/load`) resets the count, so use {@link sendAndAwaitText} there.
 */
export async function sendAndAwaitReply(
  page: Page,
  text: string,
  timeoutMs: number,
): Promise<string> {
  const settled = settledBotBubbles(page)
  const before = await settled.count()
  await sendMessage(page, text)
  await expect(settled.nth(before)).toBeVisible({ timeout: timeoutMs })
  return ((await settled.last().innerText()) ?? '').trim()
}

/** Which kind of generated media a turn is expected to render inline. */
export type MediaKind = 'image' | 'video'

/**
 * Send a prompt that should make the Channel Session generate media, and resolve once a
 * *new* inline `<img>`/`<video>` has rendered in the served log. The Session sends its
 * Artifacts as it makes them, apart from its reply, so the media itself is the signal. A
 * web-first assertion lets the auto-confirm handler tap a model-download prompt mid-wait.
 */
export async function sendAndAwaitMedia(
  page: Page,
  prompt: string,
  kind: MediaKind,
  timeoutMs: number,
): Promise<void> {
  const media = kind === 'image' ? lanImages(page) : lanVideos(page)
  const before = await media.count()
  await sendMessage(page, prompt)
  await expect(media.nth(before), `the Session rendered no new inline ${kind}`).toBeVisible({
    timeout: timeoutMs,
  })
}

/**
 * Send a plain message and resolve with the Channel Session's reply to it: the page shows
 * a Session's messages as "Agent message", quoting the message they answer.
 */
export async function sendAndAwaitSessionReply(
  page: Page,
  text: string,
  timeoutMs: number,
): Promise<string> {
  await sendMessage(page, text)
  const reply = agentRepliesTo(page, text).first()
  await expect(reply).toBeVisible({ timeout: timeoutMs })
  return ((await reply.innerText()) ?? '').trim()
}

/**
 * Send a message/command and resolve once a settled reply containing `expected`
 * is on screen. Counting bubbles cannot work for the commands that repaint the
 * log from a conversation transcript, because the repaint drops the earlier
 * replies — so match the reply itself instead.
 */
export async function sendAndAwaitText(
  page: Page,
  text: string,
  expected: string,
  timeoutMs: number,
): Promise<void> {
  await sendMessage(page, text)
  await expect(settledBotBubbles(page).filter({ hasText: expected })).toHaveCount(1, {
    timeout: timeoutMs,
  })
}
