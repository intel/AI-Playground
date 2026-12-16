import {
  test as base,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test'
import { execSync } from 'child_process'
import path from 'path'
import fs from 'fs'
import { getMainWindow } from './helpers'
import { AppDriver } from './appDriver'
import { watchAppErrors } from './appErrors'
import { noteMainProcessOutput, resetMainProcessLog } from './mainProcessLog'
import { E2E_USER_DATA_DIR } from './e2eUserDataDir'
import { onNvidiaMachine } from './hardware'

/** A launch's Hardware Mode: a real mode, or 'auto' for the machine default. */
export type E2EProductMode = ProductMode | 'auto'

/**
 * The mode a launch runs in: the test's pick first, else `E2E_PRODUCT_MODE` (a
 * whole-suite override that needs no code edits), else the machine's own full
 * mode — agent-box, or nvidia where the CUDA mode is the only NVIDIA one.
 */
function resolveLaunchProductMode(pick: E2EProductMode = 'auto'): ProductMode {
  if (pick !== 'auto') return pick
  const fromEnv = process.env.E2E_PRODUCT_MODE
  if (
    fromEnv === 'studio' ||
    fromEnv === 'essentials' ||
    fromEnv === 'nvidia' ||
    fromEnv === 'agent-box'
  )
    return fromEnv
  return onNvidiaMachine() ? 'nvidia' : 'agent-box'
}

export const VITE_PORT = 25413
export const VITE_URL = `http://127.0.0.1:${VITE_PORT}`
export const WEBUI_DIR = path.resolve(__dirname, '..')

/**
 * Build the Electron main and preload into WebUI/dist. We always rebuild rather
 * than reuse whatever is on disk: a stale `dist/main/main.js` (e.g. built before a
 * dependency was dropped) is silently launched and dies at module load with no
 * window — surfacing only as "No Electron windows appeared". Rebuilding every run
 * keeps main/preload in lockstep with the current sources and deps.
 *
 * `vite build` emits under `../build/dist` (a sibling of WebUI). All package
 * `dependencies` are marked `external` (see vite.config.mts), so the main does a
 * runtime `require('koffi')` etc. — but from `build/dist/main` Node walks up to the
 * repo-root `node_modules`, never into `WebUI/node_modules` where those deps live,
 * so the main dies at load with "Cannot find module". We therefore copy the built
 * output back inside `WebUI/dist` (the same in-WebUI layout `npm run dev` emits) so
 * the external deps resolve from `WebUI/node_modules`.
 */
let mainBuilt = false
function ensureMainBuilt(): void {
  // Build once per test-run process, not per test: launchElectronApp runs for
  // every spec, but the sources don't change mid-run, so one rebuild at the start
  // is enough to guarantee freshness.
  if (mainBuilt) return

  console.log('[e2e] Building Electron main + preload (`vite build --mode development`)...')
  execSync('npx vite build --mode development', {
    cwd: WEBUI_DIR,
    stdio: 'inherit',
    timeout: 300_000,
  })

  // Relocate the compiled main/preload/langchain from ../build/dist into WebUI/dist
  // so runtime `require` of external deps resolves against WebUI/node_modules.
  const buildBase = path.join(WEBUI_DIR, '..', 'build', 'dist')
  const distBase = path.join(WEBUI_DIR, 'dist')
  for (const sub of ['main', 'preload', 'langchain']) {
    const src = path.join(buildBase, sub)
    if (!fs.existsSync(src)) continue
    const dest = path.join(distBase, sub)
    fs.rmSync(dest, { recursive: true, force: true })
    fs.cpSync(src, dest, { recursive: true })
  }

  const built = path.join(distBase, 'main', 'main.js')
  if (!fs.existsSync(built)) {
    throw new Error(
      `[e2e] Could not find a compiled Electron main entry after build (looked at ${built})`,
    )
  }
  if (!fs.existsSync(path.join(distBase, 'preload', 'preload.js'))) {
    throw new Error(`[e2e] Built main but preload is missing next to ${built}`)
  }
  mainBuilt = true
}

export { E2E_USER_DATA_DIR } from './e2eUserDataDir'

/** Best-effort removal of a stale Electron single-instance lock (POSIX only). */
function cleanupSingletonLock(): void {
  if (process.platform === 'win32') return // Windows uses a named mutex freed on exit
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      fs.unlinkSync(path.join(E2E_USER_DATA_DIR, name))
    } catch {
      // not present
    }
  }
}

export type LaunchOptions = {
  /** A userData folder instead of E2E_USER_DATA_DIR; the single-instance lock is per folder. */
  userDataDir?: string
  /** The Hardware Mode to pin; 'auto' resolves the machine default. */
  productMode?: E2EProductMode
}

/**
 * The suite's locators are English accessible names, so the app's language must not
 * follow the OS locale: a German Windows machine renders "AI Playground Einrichtung"
 * and every name-based locator misses. Pin English via the machine-level override in
 * the launch's dev settings overlay (`ai-playground-local-settings.json`, main.ts).
 * Idempotent; the app round-trips the key when it rewrites the file.
 */
function pinEnglishLocale(userDataDir: string): void {
  const file = path.join(userDataDir, 'ai-playground-local-settings.json')
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    // absent or unreadable — start fresh; the app merges its defaults over it
  }
  if (settings.languageOverride === 'en-US') return
  settings.languageOverride = 'en-US'
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(settings, null, 2))
}

/**
 * Which features exist depends on the Hardware Mode, so a test must not run in
 * whatever the machine happens to recommend or an earlier test left persisted.
 * Pin the mode in the same dev settings overlay, rewriting it on every launch:
 * the app writes the file back, so a pin from a previous launch is not enough.
 */
function pinProductMode(userDataDir: string, mode: ProductMode): void {
  const file = path.join(userDataDir, 'ai-playground-local-settings.json')
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    // absent or unreadable — start fresh; the app merges its defaults over it
  }
  settings.productMode = mode
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(settings, null, 2))
}

async function launchOnce(options: LaunchOptions): Promise<ElectronApplication> {
  if (!options.userDataDir) cleanupSingletonLock()
  const userDataDir = options.userDataDir ?? E2E_USER_DATA_DIR
  pinEnglishLocale(userDataDir)
  pinProductMode(userDataDir, resolveLaunchProductMode(options.productMode))
  const app = await electron.launch({
    // On Linux the dev `node_modules/electron/dist/chrome-sandbox` helper isn't
    // setuid-root (only the packaged build fixes that, via after-pack.cjs), so the
    // SUID sandbox aborts startup *before* JS runs — main.ts's appendSwitch('no-sandbox')
    // is too late. Pass it on argv so it takes effect at process launch.
    args: [
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      WEBUI_DIR,
      `--user-data-dir=${userDataDir}`,
    ],
    cwd: WEBUI_DIR,
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: VITE_URL,
      VITE_DEBUG_TOOLS: 'true',
      VITE_PLATFORM_TITLE: 'from Intel®',
      NODE_ENV: 'development',
      // Preferences, Sessions and media live in Documents\AI-Playground, not in userData;
      // userDataPaths.ts's USER_DATA_ROOT_ENV moves them beside this launch's userData.
      AIPG_USER_DATA_ROOT: path.join(userDataDir, 'AI-Playground'),
      ...(process.platform === 'linux' ? { DISPLAY: process.env.DISPLAY || ':0' } : {}),
    },
    timeout: 60_000,
  })
  // Playwright discards the Electron child's stdout/stderr, so a Chromium abort
  // before `whenReady` (GPU/sandbox/missing-lib crash on Linux) leaves no trace
  // beyond "No Electron windows appeared". Mirror both streams to the test console.
  const child = app.process()
  resetMainProcessLog()
  child.stdout?.on('data', (d: Buffer) => {
    process.stdout.write(`[electron:out] ${d}`)
    noteMainProcessOutput(d.toString())
  })
  child.stderr?.on('data', (d: Buffer) => {
    process.stderr.write(`[electron:err] ${d}`)
    noteMainProcessOutput(d.toString())
  })
  child.on('exit', (code, signal) =>
    console.error(`[electron] main process exited early: code=${code} signal=${signal}`),
  )
  return app
}

export async function launchElectronApp(options: LaunchOptions = {}): Promise<ElectronApplication> {
  ensureMainBuilt()

  // Launch, then confirm the renderer window actually appears. A previous test's
  // Electron (or its backend subprocesses) not being fully reaped can make the new
  // instance hit the single-instance guard and quit with no window — especially on
  // Windows, where the guard is a named mutex we can't clear from disk. That surfaces
  // as "No Electron windows appeared within 30s". Rather than fail the test on this
  // harness-level flake, tear the dud down and relaunch once.
  const MAX_ATTEMPTS = 2
  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const app = await launchOnce(options)
    try {
      await getMainWindow(app)
      return app
    } catch (error) {
      lastError = error
      await app.close().catch(() => {})
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 3_000))
    }
  }
  throw lastError
}

/**
 * Quits through the real shutdown. Work still in flight makes the app ask before quitting, so
 * answer Quit the way a user would; with nothing in flight it just quits.
 */
export async function closeApp(app: ElectronApplication): Promise<void> {
  const window = await getMainWindow(app).catch(() => undefined)
  const closed = app.close()
  if (window) {
    void window
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Quit', exact: true })
      .click({ timeout: 60_000 })
      .catch(() => {})
  }
  await closed
}

/**
 * Specs drive the Classic prompt bar (mode buttons + thumbnail picker); Modern is the product
 * default, so the preference is written and the renderer reloaded once when it is not Classic yet.
 */
async function forceClassicPromptBar(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded')
  const changed = await page.evaluate(async () => {
    const read = await window.electronAPI.preferences.read()
    const section = read.success ? read.sections.promptBarStyle : undefined
    if ((section as { selected?: string } | undefined)?.selected === 'classic') return false
    await window.electronAPI.preferences.write('promptBarStyle', { selected: 'classic' })
    return true
  })
  if (changed) await page.reload()
}

/** Everything a spec relies on in a window: the Classic prompt bar, error capture and popup handlers. */
export async function prepareWindow(window: Page): Promise<void> {
  await forceClassicPromptBar(window)
  // Before anything else: a failing wait quotes what the app reported while it
  // ran, and the app's own on-screen notice is a toast that has usually faded
  // by then (see appErrors.ts).
  watchAppErrors(window)
  window.on('pageerror', (err) => console.error(`[renderer:error] ${err.message}`))
  if (process.env.E2E_VERBOSE) {
    window.on('console', (msg) => console.log(`[renderer:${msg.type()}] ${msg.text()}`))
  }

  // The high-memory / video-VRAM warning is an *optional* popup: it fires whenever a
  // gated preset becomes active — including when merely switching to a mode whose
  // last-used preset is gated — so it can appear before any step we control and its
  // backdrop then intercepts clicks. Auto-dismiss it wherever it shows up: tick
  // "Do not show again" (suppresses future prompts for that preset) and Confirm (which
  // proceeds with the switch). Scoped by message so it never touches other warnings.
  const memoryWarning = window
    .getByRole('dialog', { name: 'Warning' })
    .filter({ hasText: /high memory use|discrete GPUs with 16GB/i })
  await window.addLocatorHandler(memoryWarning, async (dialog) => {
    const dontShowAgain = dialog.getByRole('checkbox')
    if (await dontShowAgain.isVisible().catch(() => false)) await dontShowAgain.click()
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
  })

  // Linux without a keyring: saving a LAN chat password opens the same in-app
  // Warning dialog. Confirm so Channel setup can finish; scoped by copy so
  // it never consumes an unrelated warning.
  const insecureStorageWarning = window
    .getByRole('dialog', { name: 'Warning' })
    .filter({ hasText: /obfuscated on disk/i })
  await window.addLocatorHandler(insecureStorageWarning, async (dialog) => {
    await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
  })
}

type E2EFixtures = {
  electronApp: ElectronApplication
  window: Page
  /** High-level driver. `await app.installAllBackends()` is the start of every test. */
  app: AppDriver
}

export const test = base.extend<E2EFixtures & { productMode: E2EProductMode }>({
  // The Hardware Mode a launch runs in. Override per test/describe with
  // test.use({ productMode: 'studio' }), per whole suite with E2E_PRODUCT_MODE.
  productMode: ['auto', { option: true }],

  electronApp: async ({ productMode }, use, testInfo) => {
    const app = await launchElectronApp({ productMode })
    // The config's `trace: 'on'` covers only contexts Playwright creates, never an Electron app's.
    await app.context().tracing.start({ screenshots: true, snapshots: true })
    await use(app)
    const tracePath = testInfo.outputPath('electron-trace.zip')
    await app
      .context()
      .tracing.stop({ path: tracePath })
      .then(() => testInfo.attach('trace', { path: tracePath }))
      .catch((error) => console.warn(`[e2e] could not save the Electron trace: ${error}`))
    await closeApp(app)
  },

  window: async ({ electronApp }, use) => {
    const window = await getMainWindow(electronApp)
    await prepareWindow(window)
    await use(window)
  },

  app: async ({ window }, use) => {
    await use(new AppDriver(window))
  },
})

export { expect } from '@playwright/test'
