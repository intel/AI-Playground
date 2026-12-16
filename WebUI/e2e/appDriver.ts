import { type Page, test, expect } from '@playwright/test'
import path from 'path'
import { onLargeIntelMachine } from './hardware'
import { SetupWizardPage } from './pages/SetupWizardPage'
import {
  chooseChatBackend,
  LARGE_INTEL_CHAT_MODEL,
  LLAMACPP,
  OPENVINO,
  type ChatBackend,
} from './chatBackend'
import { AppShellPage } from './pages/AppShellPage'
import { SessionsPanelPage } from './pages/SessionsPanelPage'
import { MainPage, type PromptBarMode } from './pages/MainPage'
import { AgentModePage, type GameSummary } from './pages/AgentModePage'
import { SpecificSettingsPage } from './pages/SpecificSettingsPage'
import { DownloadDialogPage } from './pages/DownloadDialogPage'
import { ModelLibraryPage } from './pages/ModelLibraryPage'
import { ComponentManagerPage } from './pages/ComponentManagerPage'
import { ToolSettingsPage } from './pages/ToolSettingsPage'
import {
  AssistantSettingsPage,
  ASSISTANT_DEFAULT_CAPABILITIES,
} from './pages/AssistantSettingsPage'
import { sessionTabPanel, setRekaToggle } from './pages/uiControls'
import { HermesDriver } from './hermesDriver'
import { AgentLibraryPage } from './pages/AgentLibraryPage'
import { BACKENDS, BACKEND_DISPLAY_NAMES } from './backends'
import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'

const FIXTURES_DIR = path.join(__dirname, 'fixtures')
/** A real 768x512 PNG used as the input for edit / image-to-video / reference presets. */
export const FIXTURE_IMAGE = path.join(FIXTURES_DIR, 'input.png')
/** A small text document attached to an Assistant Session for its document search. */
export const FIXTURE_DOC = path.join(FIXTURES_DIR, 'sample.txt')
/** Same fact as {@link FIXTURE_DOC} but as a PDF, to cover the PDF ingestion path. */
export const FIXTURE_DOC_PDF = path.join(FIXTURES_DIR, 'sample.pdf')

/** What kind of media a ComfyUI preset is expected to produce. */
export type ComfyOutput = 'image' | 'video' | 'model3d'

/**
 * High-level entry point for the e2e suite. Every test starts with
 * `await app.installAllBackends()`, which brings the app to a running state with
 * all backends installed and up to date, whether starting fresh (Setup Wizard
 * shown) or from a previous run (app already running).
 */
export class AppDriver {
  /**
   * Budget for one game-building agent turn. Well above the chat budgets: a single
   * turn here is dozens of model steps (plan, write, edit, play-test), each a full
   * generation of its own — even on the small model these tests pin.
   */
  static readonly AGENT_GAME_TIMEOUT = 30 * 60_000

  /**
   * How long {@link runAgentGamePresetBriefly} watches a turn before calling it a
   * pass. Long enough to be past model load and into the agent's own tool loop,
   * short enough that the suite doesn't stall on a full build.
   */
  static readonly AGENT_GAME_PROGRESS_WINDOW = 60_000

  /**
   * The model the game presets are pinned to, per backend, by its picker label
   * (the last path segment of the model id).
   *
   * The presets' own `preferredModels` are big — a 35B MoE on llama.cpp — because
   * they are tuned for game quality. These tests only care that a game gets built
   * at all, so they pin the smallest model that still clears the preset gates
   * (`requiresToolCalling`, `requiresCoding`, and `requiresAgentic`): Qwen3.5-9B.
   * Qwen3.5-4B is smaller, and it is marked agentic, but the catalog sets
   * `supportsCoding` false, so Game Agent and Quick Coder do not list it.
   */
  private static readonly AGENT_GAME_MODEL: Record<string, string> = {
    'llamaCPP - GGUF': 'Qwen3.5-9B · Q4_K_M',
    OpenVINO: 'Qwen3.5-9B · int4',
  }

  /** Context size the pinned small model is run at — see the call site for why. */
  private static readonly AGENT_GAME_CONTEXT = 32768

  /** Assistant's 32k default may not fit beside the 9B on a laptop GPU, and the load fails. */
  private static readonly AGENT_CONTEXT = 8192
  private static readonly SMOKE_IMAGE_STEPS = 4
  /** Blender's MCP server alone brings ~6k tokens of tool schemas, which 8k cannot hold. */
  private static readonly MCP_CONTEXT = 16384

  readonly wizard: SetupWizardPage
  readonly shell: AppShellPage
  readonly sessions: SessionsPanelPage
  readonly main: MainPage
  readonly agent: AgentModePage
  readonly settings: SpecificSettingsPage
  readonly downloads: DownloadDialogPage
  readonly models: ModelLibraryPage
  readonly components: ComponentManagerPage
  readonly tools: ToolSettingsPage
  readonly assistant: AssistantSettingsPage
  readonly library: AgentLibraryPage
  readonly hermes: HermesDriver

  constructor(private readonly window: Page) {
    this.wizard = new SetupWizardPage(window)
    this.shell = new AppShellPage(window)
    this.sessions = new SessionsPanelPage(window)
    this.main = new MainPage(window)
    this.agent = new AgentModePage(window)
    this.settings = new SpecificSettingsPage(window)
    this.downloads = new DownloadDialogPage(window)
    this.models = new ModelLibraryPage(window)
    this.components = new ComponentManagerPage(window)
    this.tools = new ToolSettingsPage(window)
    this.assistant = new AssistantSettingsPage(window)
    this.library = new AgentLibraryPage(window)
    this.hermes = new HermesDriver(this, window)
  }

  /**
   * Install every backend (no Channels), then verify via the settings menu that
   * each is at its pinned version — updating any that are not. Idempotent: on a
   * machine where backends are already installed the wizard is skipped and only
   * the verification runs.
   */
  async installAllBackends(): Promise<void> {
    await test.step('Install all backends and reach the running app', async () => {
      const startedOnWizard = await this.waitForWizardOrRunning()

      if (startedOnWizard) {
        await test.step('Enable all backends in the Setup Wizard (no Channels)', async () => {
          await this.wizard.expectVisible()
          // Channels are off by default on a fresh machine, but this also runs on
          // one where a previous run installed it (which re-selects it on open).
          await this.wizard.disableBackend('Channels')
          await this.wizard.enableAll(BACKENDS.map((b) => b.displayName))
        })

        await test.step('Install and continue to the running app', async () => {
          await this.wizard.installAndContinue()
        })
      }

      await this.shell.expectRunning()

      await test.step('Verify each backend is up to date, updating to the pinned version if not', async () => {
        await this.shell.openSetupWizard()
        await this.wizard.expectVisible()
        // Re-opening the wizard reseeds install selection and re-enables any
        // installed backend, so deactivate Channels again before continuing.
        await this.wizard.disableBackend('Channels')

        for (const backend of BACKENDS.filter((b) => b.hasVersionAction)) {
          await test.step(`Check ${backend.displayName} version`, async () => {
            // Skip backends unavailable in the current product mode (e.g. OpenVINO
            // is disabled in NVIDIA mode) — they are neither installed nor updated.
            if (!(await this.wizard.isAvailable(backend.displayName))) return
            if (await this.wizard.hasUpdateAvailable(backend.displayName)) {
              await this.wizard.updateToLatest(backend.displayName)
            }
            expect(await this.wizard.hasUpdateAvailable(backend.displayName)).toBe(false)
          })
        }

        // Re-point every preset at the default GPU so tests run on a consistent
        // device regardless of any device selections persisted from earlier runs.
        // overrideDeviceSelections() toggles the switch AND asserts it engaged (fails
        // here if the toggle silently doesn't flip); the effect is applied on commit
        // (continueOut) below. No-op where no GPU section is shown.
        await test.step('Override all preset device selections to the default GPU', async () => {
          const engaged = await this.wizard.overrideDeviceSelections()
          test.info().annotations.push({
            type: 'device-override',
            description: engaged
              ? 'toggle engaged; presets re-pointed to default GPU on commit'
              : 'no Default GPU section (no selectable GPU) — override skipped',
          })
        })

        // The Hardware Mode is pinned at launch by the fixture (see fixtures.ts),
        // so there is no mode left by an earlier test to correct here.

        await this.wizard.continueOut()
        await this.shell.expectRunning()
        // Leave a clean main view (App Settings re-opens on return and
        // would otherwise occlude the prompt area for follow-up steps).
        await this.shell.ensureSettingsClosed()
      })

      // The app reopens the last Session, whose turns (and agent history) earlier runs left.
      await test.step('Start a new Session', async () => {
        await this.shell.startNewSession()
        await expect(this.window.getByRole('article', { name: 'Assistant response' })).toHaveCount(
          0,
        )
        // A new Session switches to Assistant unless it is gated; let that land before a
        // test picks its own preset, or the late switch would override it.
        await expect(this.main.activePresetIndicator(HARNESS_CHAT_PRESET))
          .toBeVisible({ timeout: 30_000 })
          .catch(() => {})
      })
    })
  }

  /**
   * The reduced modes (Essentials, Studio) ship no Agent Maker, so a suite that
   * creates Agents needs the full agent box. Stages it through the wizard and
   * applies it; a no-op when the header's Agent Library button is already there
   * (the full modes, or no mode chosen yet). Deliberately does not touch the
   * backends' install selection, so a configured Channels backend stays on.
   */
  async ensureAgentBoxMode(): Promise<void> {
    const libraryButton = this.window
      .getByRole('banner')
      .getByRole('button', { name: 'Open the Agent Library', exact: true })
    if (await libraryButton.isVisible().catch(() => false)) return

    await test.step('Switch to the agent box mode for the Agent Maker', async () => {
      await this.shell.openSetupWizard()
      await this.wizard.expectVisible()
      const staged = await this.wizard.selectHardwareMode('agent box')
      expect(staged, 'the wizard should offer the agent box mode').toBe(true)
      await this.wizard.continueOut()
      await this.shell.expectRunning()
      await this.shell.ensureSettingsClosed()
      await expect(libraryButton).toBeVisible({ timeout: 30_000 })
    })
  }

  /**
   * Switch to `mode` and select `preset`. Returns false when the preset isn't
   * offered in the current product mode — either the whole mode has no presets (its
   * prompt-area button is absent) or the preset card isn't in the grid. On success the
   * Inferencing tab is left shown so callers can set preset-specific inputs (e.g.
   * reference images) before returning to the Viewport.
   */
  private async selectModeAndPreset(mode: PromptBarMode, preset: string): Promise<boolean> {
    if (
      !(await this.main
        .modeButton(mode)
        .isVisible()
        .catch(() => false))
    ) {
      return false
    }
    // Preset selection lives in the prompt-area quick picker (the mode button is
    // its popover trigger), not the settings tabs. Returns false when the
    // preset isn't offered for this mode so the caller can skip.
    if (!(await this.main.selectPreset(mode, preset))) {
      return false
    }
    // Leave the settings tabs shown so callers can set preset-specific inputs
    // (e.g. reference images) before returning to the Viewport. Reset first, so those
    // inputs are applied on top of the preset's defaults rather than on top of
    // whatever a previous run left saved for it.
    await this.resetPresetDefaults()
    return true
  }

  /** One chat preset, one reply; skips when the preset isn't offered in this product mode. */
  async runChatPreset(opts: {
    preset: string
    prompt: string
    attach?: 'image' | 'document'
    /** Which RAG document format to attach when `attach === 'document'`. Defaults to txt. */
    doc?: 'txt' | 'pdf'
  }): Promise<void> {
    const available = await test.step(`Select Assistant preset "${opts.preset}"`, () =>
      this.selectModeAndPreset('Assistant', opts.preset))
    test.skip(!available, `Preset "${opts.preset}" is not available in this product mode`)

    await this.pickChatBackend()

    // With "Files and shell" on, an agent preset just reads the small attachment, which answers
    // correctly but shows no Source Docs; only `rag` does. A chat preset has no capabilities.
    if (opts.attach === 'document') {
      await test.step('Leave document search as the only capability', () =>
        this.assistant.enforceCapabilities(['Document search']))
    }

    await this.settings.close()

    if (opts.attach === 'image') await this.main.attachChatFile(FIXTURE_IMAGE)
    if (opts.attach === 'document') {
      await this.main.attachChatFile(opts.doc === 'pdf' ? FIXTURE_DOC_PDF : FIXTURE_DOC)
      // A RAG doc is indexed with an embedding model that may need downloading first.
      await this.resolveDownloadsOrSkip('the embedding model')
    }

    await test.step('Send prompt and expect a text reply', async () => {
      await this.main.sendPrompt(opts.prompt)
      // First use of a chat model downloads it via the same dialog.
      await this.resolveDownloadsOrSkip(`the "${opts.preset}" model`)
      // waitForAssistantAnswer waits for the turn to go idle, then asserts a reply.
      await this.main.waitForAssistantAnswer()
      expect(await this.main.lastAssistantText()).not.toEqual('')
      await this.main.assertWellFormedResponse()
      if (opts.attach === 'document') {
        await expect(
          this.main.sourceDocsBadge,
          'an answer drawn from the attached document should show its sources',
        ).toBeVisible()
      }
    })
  }

  /**
   * Send a long text Turn and stop it: Stop gives way to the Stopping spinner, and
   * Send returns only once main releases the Turn. The ten-second "Still stopping…"
   * escalation is covered by the model test, not this one.
   */
  async runStopTextTurn(): Promise<void> {
    // Its shipped 128k context does not load on an 8 GB GPU, and a turn that dies loading
    // ends before there is anything to stop.
    const available = await this.prepareAgentPreset()
    test.skip(!available, `Preset "${HARNESS_CHAT_PRESET}" is not available in this product mode`)

    await test.step('Start a long text Turn', async () => {
      await this.main.sendPrompt('Write a detailed 1000-word history of computing.')
      await this.resolveDownloadsOrSkip(`the "${HARNESS_CHAT_PRESET}" model`)
      await expect(this.main.busyButton).toBeVisible({ timeout: 60_000 })
      // Stop while it generates, so there is a running request for main to release.
      await expect(this.main.assistantResponses.last()).toBeVisible({
        timeout: MainPage.TEXT_TIMEOUT,
      })
    })

    await this.stopTurn()
  }

  /**
   * Put the active preset back to its shipped defaults, before the test changes
   * anything of its own. Shows the Inferencing tab and leaves it shown.
   *
   * Why every preset flow starts here: preset settings persist to disk per preset,
   * so a run inherits whatever the last one (or a hand-driven session) left behind.
   * That is how the Intel-box agentic smoke failed on llama.cpp — the Assistant
   * preset had a saved model of smollm2-1.7b, which cannot tool-call, so the tool
   * checkboxes the test wanted were hidden behind "The selected model does not
   * support tool calling" and never became visible. Resetting first makes each test
   * start from the preset as shipped rather than from the machine's history.
   *
   * One limit worth knowing: the reload applies `preferredModels` for the backend
   * it lands on — the preset's first *running* backend (textInference's
   * selectBestBackend), i.e. llama.cpp in practice. A test that then pins the other
   * backend still gets whatever model was last selected for that one. Resetting
   * after the pin would not help either: the reset re-picks the backend and would
   * undo the pin. Pin a model explicitly where the choice has to be exact.
   */
  async resetPresetDefaults(): Promise<void> {
    await test.step('Reset the active preset to its defaults', async () => {
      await this.settings.open()
      const reset = await this.settings.resetPresetDefaults()
      test.info().annotations.push({
        type: 'preset-reset',
        description: reset ? 'reset to preset defaults' : 'no reset control',
      })
    })
  }

  /**
   * Put the active preset on the run's chat backend ({@link chooseChatBackend}): the one the
   * script pins, else a random one — llama.cpp alone on NVIDIA, whose mode has no OpenVINO.
   * Must be called with the Inferencing tab shown; leaves it shown.
   */
  private async pickChatBackend(): Promise<ChatBackend> {
    const offered = await test.step('Read the offered backends', () =>
      this.settings.availableBackends())
    const chosen = chooseChatBackend(offered)
    if (offered.length > 0) {
      await test.step(`Switch backend to ${chosen.name}`, () =>
        this.settings.selectBackend(chosen.label))
    }
    return chosen
  }

  /**
   * Drive one of the game agent presets (Game Agent, Quick Coder) through its main
   * flow: select it, start a fresh game, run a single build turn on a randomly
   * chosen backend, and hand back the game folder it produced for the caller to
   * assert on.
   *
   * Both presets are co-branded on Acer systems ("Acer Game Agent"); `selectPreset`
   * keys off the unbranded `data-aipg-preset-name`, so the canonical name works
   * everywhere. Returns null when the preset isn't offered in this product mode so
   * the caller can skip.
   */
  async runAgentGamePreset(opts: { preset: string; prompt: string }): Promise<GameSummary | null> {
    const ready = await this.prepareAgentGamePreset(opts.preset)
    if (!ready) return null

    // Everything already in the library is the baseline; the turn's game is whatever
    // is there afterwards that isn't.
    const before = await this.agent.gameDirs()

    return test.step(`Build a game with "${opts.preset}"`, async () => {
      await this.startAgentTurn(opts.prompt)
      // One turn, many possible downloads: the chat model up front, and for Game
      // Agent an image model mid-turn when it draws the thumbnail. waitForAgenticMediaTurn
      // clears each dialog as it appears and returns once the turn goes idle.
      await this.waitForAgenticMediaTurn(AppDriver.AGENT_GAME_TIMEOUT)
      await this.agent.assertNoTurnError()
      return this.agent.gameCreatedSince(before)
    })
  }

  /**
   * The shorter proof for a game preset: select it, send one build request, and
   * watch the agent stay at work for {@link AGENT_GAME_PROGRESS_WINDOW}, then stop
   * the turn and hand back. Returns false when the preset isn't offered in this
   * product mode so the caller can skip.
   *
   * Why this exists next to {@link runAgentGamePreset}: a full Game Agent build is
   * dozens of model steps and runs well past half an hour on the pinned 9B model,
   * which is too long to sit in the suite. What actually regresses — preset wiring,
   * model/backend load, the agent harness starting and driving its tool loop — all
   * shows up in the first minute, so this asserts that much and no more. It does
   * NOT prove a finished game; {@link runAgentGamePreset} still does that for the
   * one-shot Quick Coder preset.
   */
  async runAgentGamePresetBriefly(opts: { preset: string; prompt: string }): Promise<boolean> {
    const ready = await this.prepareAgentGamePreset(opts.preset)
    if (!ready) return false

    await test.step(`Watch "${opts.preset}" work for ${AppDriver.AGENT_GAME_PROGRESS_WINDOW}ms`, async () => {
      await this.startAgentTurn(opts.prompt)
      const outcome = await this.watchAgenticTurn(AppDriver.AGENT_GAME_PROGRESS_WINDOW)
      // An early finish is a pass, not a failure — the turn got where it was going
      // sooner than expected. Either way the error banner decides.
      await this.agent.assertNoTurnError()
      test.info().annotations.push({
        type: 'turn',
        description:
          outcome === 'working'
            ? `still working after ${AppDriver.AGENT_GAME_PROGRESS_WINDOW}ms`
            : 'turn finished inside the observation window',
      })
      if (outcome === 'working') await this.stopTurn()
    })
    return true
  }

  /**
   * Shared first half of the game-preset flow: check the Assistant picker is one
   * flat row, select the preset, pin the small
   * model on a randomly chosen backend, and start a fresh game. False when the
   * preset isn't offered in this product mode.
   */
  private async prepareAgentGamePreset(preset: string): Promise<boolean> {
    await test.step('Assistant picker is one flat row', () => this.main.expectFlatAssistantPicker())
    const selected = await test.step(`Select agent preset "${preset}"`, () =>
      this.main.selectPreset('Assistant', preset))
    if (!selected) return false

    // Reset before the pins below, never after: a reset would undo them.
    await this.resetPresetDefaults()

    await test.step("Start a fresh game on the run's chat backend", async () => {
      const backend = await this.pickChatBackend()
      // After the backend, never before: the model list is per-backend, so a model
      // picked first would be replaced when the backend changes under it.
      const model =
        AppDriver.AGENT_GAME_MODEL[backend.label] ?? AppDriver.AGENT_GAME_MODEL[LLAMACPP.label]
      await test.step(`Pin the small agent model: ${model}`, () => this.settings.selectModel(model))
      // The preset asks for 128k, the size its big preferred model is tuned for. The
      // pinned model on a laptop GPU cannot allocate a KV cache that size, and llama.cpp then
      // refuses to load the model at all — the turn dies inside ensureReadyForInference
      // before it ever starts. Still well above the 32k the panel says agentic sessions
      // want. A no-op on OpenVINO GPU, which has no such setting to get wrong.
      await test.step(`Lower the context size to ${AppDriver.AGENT_GAME_CONTEXT}`, () =>
        this.settings.setContextSize(AppDriver.AGENT_GAME_CONTEXT))
      // Switching preset by hand already clears the workspace (agentMode.ts), but a
      // re-run that lands on the preset already active doesn't — so ask explicitly.
      // The folder itself is minted by the first turn.
      await this.settings.open('Attributes')
      await expect(
        this.agent.newGameButton,
        'a game preset should manage its own folder and offer "New game"',
      ).toBeVisible({ timeout: 15_000 })
      await this.agent.newGameButton.click()
      await this.settings.close()
    })
    return true
  }

  /**
   * Send the build request and insist the turn actually starts. `generate()` can
   * throw before it ever sets `processing` — a backend that won't load the model
   * dies in ensureReadyForInference — and the busy control then never appears. The
   * turn pollers read that as "already finished" and the run sails on to assert
   * against a folder nothing was ever written to, reporting an empty index.html
   * instead of the load failure that caused it. No real build turn starts this
   * fast, so a missing busy control here is the failure itself.
   */
  private async startAgentTurn(prompt: string): Promise<void> {
    await this.main.sendPrompt(prompt)
    await expect(
      this.main.busyButton,
      'the agent turn never started — the model or backend most likely failed to load (check the app log)',
    ).toBeVisible({ timeout: 60_000 })
  }

  /**
   * Poll a running agent turn for at most `window` ms, clearing model-download
   * dialogs as they appear (the chat model up front, an image model mid-turn).
   * Returns 'working' if the turn was still running when the window ran out, or
   * 'finished' if it went idle first.
   */
  private async watchAgenticTurn(window: number): Promise<'working' | 'finished'> {
    const deadline = Date.now() + window
    while (Date.now() < deadline) {
      if (await this.downloads.isOpen()) {
        const outcome = await this.downloads.resolve(deadline - Date.now())
        test.skip(
          outcome === 'blocked',
          'Skipping: a model needed for this generation is gated / unavailable without Hugging Face access',
        )
        continue
      }
      if (!(await this.main.isBusy())) return 'finished'
      await this.main.pause()
    }
    return 'working'
  }

  /**
   * Cut a running turn short: press Stop, wait for the Stopping spinner, and wait for
   * main to release the turn before Send returns. Best-effort on the click — a turn
   * that ends on its own between the check and the press leaves nothing to click.
   */
  async stopTurn(timeout = 60_000): Promise<void> {
    await test.step('Stop the turn', async () => {
      const pressed = await this.main.busyButton
        .click({ timeout: 10_000 })
        .then(() => true)
        .catch(() => false)
      // Stopping lasts until main releases the turn; a release in milliseconds can pass
      // between two polls, so Send already back counts as having gone through it.
      if (pressed) {
        await expect(this.main.stoppingButton.or(this.main.sendButton)).toBeVisible({
          timeout: 10_000,
        })
      }
      await expect(this.main.busyButton).toBeHidden({ timeout })
      await expect(this.main.sendButton).toBeVisible({ timeout: 20_000 })
    })
  }

  /**
   * Select the general-purpose "Assistant" preset on its defaults, a backend (`backend`'s
   * picker label, or one at random) and a `contextSize` context. It works in the
   * open Session's own folder, so there is no folder to pick. Returns false when the
   * preset, or the asked-for backend, isn't offered in this product mode.
   */
  /**
   * Select Assistant on its defaults, then put it on `backend` (else the run's chat backend),
   * lower the context and narrow the media workflows to `mediaWorkflows` — none unless the test
   * asks, since every preset in the catalog costs prompt; `'defaults'` leaves the selection the
   * reset restored, for a test that measures it. Returns the backend, or null when Assistant or
   * a given `backend` is not offered.
   */
  async prepareAgentPreset(
    backend?: ChatBackend,
    contextSize = AppDriver.AGENT_CONTEXT,
    mediaWorkflows: readonly string[] | 'defaults' = [],
  ): Promise<ChatBackend | null> {
    const selected = await test.step(`Select agent preset "${HARNESS_CHAT_PRESET}"`, () =>
      this.main.selectPreset('Assistant', HARNESS_CHAT_PRESET))
    if (!selected) return null

    // Reset before the context size below, never after — a reset would undo it.
    await this.resetPresetDefaults()

    return test.step(`Run the agent on ${backend?.name ?? "the run's chat backend"}`, async () => {
      let chosen = backend
      if (chosen) {
        const offered = await this.settings.availableBackends()
        if (offered.length > 0 && !offered.includes(chosen.label)) return null
        if (offered.length > 0) await this.settings.selectBackend(chosen.label)
      } else {
        chosen = await this.pickChatBackend()
      }
      if (chosen.label === OPENVINO.label && onLargeIntelMachine()) {
        await test.step(`Pin ${LARGE_INTEL_CHAT_MODEL}, the default on a 16 GB+ Intel machine`, () =>
          this.settings.selectModel(LARGE_INTEL_CHAT_MODEL))
      }
      // A no-op on OpenVINO GPU, which has no such setting to get wrong.
      await test.step(`Lower the context size to ${contextSize}`, () =>
        this.settings.setContextSize(contextSize))
      if (mediaWorkflows !== 'defaults') {
        await test.step(`Keep only these media workflows: ${mediaWorkflows.join(', ') || 'none'}`, () =>
          this.tools.useOnlyWorkflows(mediaWorkflows))
      }
      await this.settings.close()
      return chosen
    })
  }

  /** Send one prompt to the active agent preset and wait until its turn has finished cleanly. */
  async runAgentTurn(prompt: string, timeout: number): Promise<void> {
    await this.startAgentTurn(prompt)
    await this.waitForAgenticMediaTurn(timeout)
    await this.agent.assertNoTurnError()
  }

  /** Agentic smoke: haiku, image, toolbar reveal; false when Assistant isn't offered here. */
  async runAgentPreset(opts: {
    prompt: string
    imagePrompt: string
    backend?: ChatBackend
    mediaWorkflows: readonly string[]
  }): Promise<boolean> {
    if (!(await this.prepareAgentPreset(opts.backend, undefined, opts.mediaWorkflows))) return false

    let imagesBefore = 0

    await test.step('Prompt 1: write a haiku → expect a reply', async () => {
      // startAgentTurn insists the turn actually starts: a model that won't load
      // dies in ensureReadyForInference and never raises the busy control, which
      // would otherwise surface much later as "the agent produced no image".
      await this.startAgentTurn(opts.prompt)
      // The preset's default model is pulled on first use, via the same download
      // dialog the turn poller clears.
      await this.waitForAgenticMediaTurn(MainPage.TEXT_TIMEOUT)
      await this.agent.assertNoTurnError()
      expect(
        await this.agent.transcriptText(),
        'the agent turn finished but put nothing on screen',
      ).not.toEqual('')
      // The agent may generate media unprompted on the text turn, so the image turn
      // asserts it ADDED an image rather than that this was zero.
      imagesBefore = await this.main.generatedImages.count()
    })

    await test.step('Prompt 2: turn the haiku into an image → expect an image', async () => {
      await this.startAgentTurn(opts.imagePrompt)
      await this.waitForAgenticMediaTurn(MainPage.IMAGE_TIMEOUT)
      await this.agent.assertNoTurnError()
      await this.main.assertNoGenerationError()
      expect(await this.main.generatedImages.count()).toBeGreaterThan(imagesBefore)
    })

    await test.step('Image toolbar: hidden until hover, shown where nothing can hover', async () => {
      await this.main.expectResultToolbarRevealedOnHover()
    })

    await test.step('Image toolbar: Delete removes the file once confirmed', async () => {
      await this.main.deleteNewestResult()
    })

    return true
  }

  /**
   * Ensure the audio-only Qwen3-TTS backend is installed. Kept out of
   * {@link installAllBackends} on purpose: it pulls a heavy TTS model that only the
   * Text-to-Speech test needs, so the other specs shouldn't pay for it. Opens the
   * wizard, expands Core Services (which owns the speech rows), enables the
   * backend if it's offered in this product mode, and installs it. Returns false
   * (leaving the app running) when TTS isn't available so the caller can skip.
   */
  async ensureTtsBackendInstalled(): Promise<boolean> {
    return test.step('Ensure the Text-to-Speech backend is installed', async () => {
      await this.shell.openSetupWizard()
      await this.wizard.expectVisible()
      // Re-opening the wizard re-enables installed backends; keep Channels off so
      // it doesn't divert to its setup page after install.
      await this.wizard.disableBackend('Channels')
      // The speech sidecars are nested under Core Services and collapsed on open.
      await this.wizard.expandCoreServices()

      const ttsRow = BACKEND_DISPLAY_NAMES['qwen3-tts-backend']
      const available = await this.wizard.isAvailable(ttsRow)
      if (available) await this.wizard.enable(ttsRow)

      // "Install & Continue" when TTS is pending, otherwise a no-op "Continue".
      await this.wizard.installAndContinue()
      await this.shell.expectRunning()
      await this.shell.ensureSettingsClosed()
      return available
    })
  }

  /**
   * Install the speech sidecars a speech tool can run on — Qwen3-TTS, and Standalone Whisper
   * (the NVIDIA mode's only Speech To Text). Like {@link ensureTtsBackendInstalled}, kept out of
   * {@link installAllBackends}; a sidecar this product mode does not offer is left alone.
   */
  async ensureSpeechBackendsInstalled(): Promise<void> {
    await test.step('Ensure the speech sidecars are installed', async () => {
      await this.shell.openSetupWizard()
      await this.wizard.expectVisible()
      await this.wizard.disableBackend('Channels')
      await this.wizard.expandCoreServices()
      for (const row of [
        BACKEND_DISPLAY_NAMES['qwen3-tts-backend'],
        BACKEND_DISPLAY_NAMES['whisper-backend'],
      ]) {
        if (await this.wizard.isAvailable(row)) await this.wizard.enable(row)
      }
      await this.wizard.installAndContinue()
      await this.shell.expectRunning()
      await this.shell.ensureSettingsClosed()
    })
  }

  /**
   * Ensure the Channels backend is installed and the app is running. Mirrors
   * {@link ensureTtsBackendInstalled}: {@link installAllBackends} deliberately
   * turns Channels OFF (they divert to their own setup page after install), so the
   * Channel specs re-enable and install it explicitly. Returns false (app left
   * running) when Channels aren't offered in this product mode so the caller can
   * skip.
   */
  async ensureChannelsBackendInstalled(): Promise<boolean> {
    return test.step('Ensure the Channels backend is installed', async () => {
      await this.shell.openSetupWizard()
      await this.wizard.expectVisible()
      const available = await this.wizard.isAvailable('Channels')
      if (available) await this.wizard.enable('Channels')
      // "Install & Continue" when Channels are pending; else a no-op "Continue".
      // Enabling Channels routes to its own setup page after install, so we do
      // NOT assert the running shell here — the caller (ChannelsPage) drives the
      // setup screen next, whether we landed on it directly or on the shell.
      await this.wizard.installAndContinue()
      return available
    })
  }

  /**
   * Drive the "Text to Speech" preset end to end: select it, synthesize once with the
   * default voice, then create a custom ("designed") voice and synthesize again with
   * it — asserting a *second*, distinct audio result appears (TTS answers with an audio
   * bubble, never a text reply). The Text-to-Speech flow must always run to completion:
   * an unavailable preset or a gated model is a failure, never a skip.
   *
   * Also covers the regressions reported against this flow:
   *  - creating a voice pulls the voice-design weights at save time, so no download
   *    dialog ambushes the first synthesis with it;
   *  - Regenerate re-synthesizes instead of loading a chat model into a TTS thread;
   *  - a saved voice is reproducible — the same text comes back as the same audio,
   *    until the user deliberately changes its seed. Identity is held by cloning the
   *    voice's preview recording, not by the seed, which only fixes the draw at save
   *    time (see QWEN3_TTS_MODEL_REPOS.voiceClone).
   */
  async runTtsPreset(opts: {
    text: string
    newVoice: { name: string; description: string; text: string }
  }): Promise<void> {
    const available = await test.step('Select Audio preset "Text to Speech"', () =>
      this.selectModeAndPreset('Audio', 'Text to Speech'))
    expect(available, 'Preset "Text to Speech" must be available in this product mode').toBe(true)

    await this.resetPresetDefaults()

    // The engine applies to every Session and outlives the run, so the Kokoro spec can leave
    // it on Kokoro, whose voice list has no Ryan.
    await test.step('Use the Qwen TTS engine', async () => {
      await this.settings.open('Inferencing')
      await this.settings.selectTtsEngine('Qwen TTS')
    })

    await test.step('Start from a known voice selection', async () => {
      // The app's TTS settings persist across runs (saved voices and the active
      // voice selection live in the store's persisted state), so a second run would
      // otherwise open with the custom voice a previous run created still selected —
      // making "the default voice" a designed voice, skipping the preset-speaker path
      // entirely, and turning "create a voice" into "re-save the same voice". Pin a
      // built-in speaker and drop the leftover voice so both paths are exercised.
      await this.settings.open('Attributes')
      await this.settings.deleteTtsVoiceIfPresent(opts.newVoice.name)
      await this.settings.selectTtsVoice(/^Ryan\b/)
      await this.settings.close()
    })

    await test.step('Synthesize speech with the default voice', async () => {
      await this.main.sendPrompt(opts.text)
      // First synthesis may download the TTS model via the same dialog.
      await this.resolveDownloadsOrFail('the Text-to-Speech model')
      await this.main.waitForTtsAudioCount(1)
    })

    await test.step('Create a custom voice and synthesize a second audio with it', async () => {
      await this.settings.open('Attributes')
      // A created voice needs two checkpoints that the preset speakers don't: voice
      // design invents it, and the Base model clones it for everything it says later.
      // Saving is what offers both downloads, so those dialogs belong to THIS step —
      // and they have to be cleared *while* the save is in flight, since the save is
      // what is blocked on them.
      await this.settings.createTtsVoice({
        name: opts.newVoice.name,
        description: opts.newVoice.description,
        resolveDownloads: () =>
          this.resolveDownloadSequenceOrFail('the custom-voice Text-to-Speech models'),
      })

      // "Save & preview" generated an introduction and kept it, so the card can be
      // played back without another synthesis.
      expect(
        await this.settings.savedTtsVoiceHasPreview(opts.newVoice.name),
        'a voice saved via "Save & preview" should offer playback of its stored preview',
      ).toBe(true)
      await this.settings.playSavedTtsVoice(opts.newVoice.name)
      expect(
        await this.downloads.resolve(),
        'playing a stored preview must not synthesize (and so never prompt for a model)',
      ).toBe('none')
      await this.settings.close()

      await this.main.sendPrompt(opts.newVoice.text)
      // …and therefore the first synthesis with the new voice must not need one:
      // `resolve()` returns 'none' when no dialog shows within its window.
      expect(
        await this.downloads.resolve(),
        'the custom-voice model should already be installed by "Save & preview" — synthesis must not prompt for a download',
      ).toBe('none')
      // The audio turn names no voice; the re-seed step below proves the saved voice speaks,
      // since a leftover preset speaker would not change with its seed.
      await this.main.waitForTtsAudioCount(2)
    })

    const beforeRegenerate = await this.main.ttsAudioFingerprint()

    await test.step('Regenerate re-synthesizes instead of loading a chat model', async () => {
      await this.main.regenerateLastTurn()
      // A TTS thread has no chat model; regenerating must never reach for one.
      expect(
        await this.downloads.resolve(),
        'regenerating a Text-to-Speech turn must not pull a chat model',
      ).toBe('none')
      // The audio turn is replaced, not appended to — still two results, the last
      // of which is audio (a text reply here would mean the LLM path ran).
      await this.main.waitForTtsAudioCount(2)
      await expect(
        this.main.ttsAudioPlayer,
        'the regenerated turn should be an audio result, not a text reply',
      ).toBeVisible({ timeout: 15_000 })
      // Same voice, same text, pinned seed → the same audio back.
      expect(
        await this.main.ttsAudioFingerprint(),
        'regenerating the same text with the same saved voice should reproduce the same audio',
      ).toBe(beforeRegenerate)
    })

    await test.step('The saved voice still sounds the same on a later turn', async () => {
      await this.main.sendPrompt(opts.newVoice.text)
      expect(await this.downloads.resolve()).toBe('none')
      await this.main.waitForTtsAudioCount(3)
      expect(
        await this.main.ttsAudioFingerprint(),
        'coming back to a saved voice and synthesizing the same text again should give the same voice',
      ).toBe(beforeRegenerate)
    })

    await test.step('Editing a voice loads it back into the form', async () => {
      await this.settings.open('Attributes')
      await this.settings.editSavedTtsVoice(opts.newVoice.name)
      // Edit restores the whole voice, seed included — that is what makes the saved
      // speaker adjustable instead of only replaceable.
      expect(
        await this.settings.ttsSeed(),
        'editing a saved voice should load its pinned seed, not a fresh one',
      ).toMatch(/^\d+$/)
      await this.settings.close()
    })

    await test.step('Re-saving with a new seed draws a different speaker', async () => {
      await this.settings.open('Attributes')
      await this.settings.editSavedTtsVoice(opts.newVoice.name)
      await this.settings.rollTtsSeed()
      // Same name → the save must ask before replacing the existing voice.
      await this.settings.createTtsVoice({
        name: opts.newVoice.name,
        description: opts.newVoice.description,
        expectOverwrite: true,
      })
      await this.settings.close()

      await this.main.sendPrompt(opts.newVoice.text)
      expect(await this.downloads.resolve()).toBe('none')
      await this.main.waitForTtsAudioCount(4)
      expect(
        await this.main.ttsAudioFingerprint(),
        'a re-seeded voice should sound different (otherwise the seed never reaches synthesis)',
      ).not.toBe(beforeRegenerate)
    })
  }

  /**
   * Pin the active chat preset's backend to `label` (e.g. 'llamaCPP - GGUF', 'OpenVINO'),
   * so an agentic test runs on a known backend instead of "whichever happens to be
   * running". Returns false when that backend isn't available for the active preset in
   * the current product mode, so an optional-backend variant can skip.
   *
   * Availability: when the preset exposes a backend picker we honor its list (and select
   * `label` from it). When it doesn't (a single-backend preset, no picker), we can't
   * switch — that lone backend is llama.cpp (the universal default), so a mandatory
   * (`optional === false`) request counts as satisfied and any other as unavailable.
   */
  async selectChatBackendOrSkip(label: string, optional: boolean): Promise<boolean> {
    return test.step(`Pin chat backend: ${label}`, async () => {
      await this.settings.open()
      const offered = await this.settings.availableBackends()
      let available: boolean
      if (offered.length === 0) {
        // No picker → the preset is locked to its single (llama.cpp) backend.
        available = !optional
      } else {
        available = offered.includes(label)
        if (available) await this.settings.selectBackend(label)
      }
      await this.settings.close()
      return available
    })
  }

  /**
   * Open the Inferencing tab and select the first inference device whose label contains
   * `substring` (e.g. 'NPU'). Returns false when the active backend exposes no matching
   * device (or no device picker at all). The pick is Session-owned and applies at the
   * Session's next turn — the backend relaunches on that device while the turn's model
   * loads, so callers should resolve any model-download dialog at the send.
   */
  async selectChatDeviceOrSkip(substring: string): Promise<boolean> {
    return test.step(`Select chat inference device: ${substring}`, async () => {
      await this.settings.open()
      const selected = await this.settings.selectDeviceContaining(substring)
      await this.settings.close()
      return selected
    })
  }

  /**
   * Assistant-on-NPU smoke: pin the OpenVINO chat backend, switch its inference device
   * to the NPU, then run a single text turn (compose a haiku) and assert a non-empty,
   * well-formed reply. Skips when OpenVINO isn't offered in this product mode or the
   * machine exposes no NPU device — NPU hardware is environment-specific. Expects
   * Assistant to already be active. (The default-GPU override applied by
   * {@link installAllBackends} is irrelevant here — the NPU device is picked after.)
   */
  async runNpuHaiku(prompt: string): Promise<void> {
    // OpenVINO (OVMS) is the only backend that exposes the NPU as an inference device.
    const pinned = await this.selectChatBackendOrSkip('OpenVINO', true)
    test.skip(!pinned, 'OpenVINO chat backend is not available in this product mode')

    const onNpu = await this.selectChatDeviceOrSkip('NPU')
    test.skip(!onNpu, 'No NPU inference device is available on this machine')

    await test.step('Compose a haiku on the NPU and expect a text reply', async () => {
      await this.main.sendPrompt(prompt)
      // Switching to the NPU restarts OpenVINO; first use may pull the model via the dialog.
      await this.resolveDownloadsOrSkip('the OpenVINO model on the NPU')
      await this.main.waitForAssistantAnswer()
      expect(await this.main.lastAssistantText()).not.toEqual('')
      await this.main.assertWellFormedResponse()
    })
  }

  /**
   * Enforce Assistant's shipped tool selection, since Session Settings saved as the
   * default by an earlier run would otherwise leak in: its default capabilities (media,
   * document search, web) and no MCP server, and in the Media tools slice every tool but
   * Capture screenshot with every workflow enabled. Expects Assistant to be active.
   */
  async configureAgenticTools(): Promise<void> {
    await test.step("Enforce Assistant's default tool selection", async () => {
      await this.settings.open('Attributes')
      await this.assistant.enforceCapabilities(ASSISTANT_DEFAULT_CAPABILITIES)
      const applied = await this.tools.applyDefaultTools()
      if (!applied) {
        test.info().annotations.push({
          type: 'tools',
          description: 'media tools not shown (model without tool calling?) — skipped',
        })
      }
      await this.settings.close()
    })
  }

  /**
   * Give a reasoning model room to emit a real final answer instead of a reasoning-only
   * turn: raise max-new-tokens to its ceiling and turn thinking off. A heavy-context
   * agentic turn (the 'defaults' tool set fills a large part of the window) can otherwise
   * spend its whole output budget inside <think> and finish with an empty reply, which
   * reads as "no assistant response". Works on Assistant and on a chat preset;
   * each control is a best-effort no-op when the model/preset doesn't expose it.
   */
  async relaxChatGenerationBudget(): Promise<void> {
    await test.step('Raise max tokens and disable thinking for a reliable final answer', async () => {
      await this.settings.open()
      const region = sessionTabPanel(this.window, 'Inferencing')
      const maxTokens = region.getByLabel('Max Tokens')
      if (await maxTokens.isVisible().catch(() => false)) {
        await maxTokens.fill('32768')
        // Assistant's field applies on change, which fires when it loses focus.
        await maxTokens.blur()
      }
      const chatThinking = region.getByRole('checkbox', { name: 'Thinking', exact: true })
      const agentThinking = region.getByRole('checkbox', { name: /^Think before acting/ })
      if (await chatThinking.isVisible().catch(() => false)) {
        await setRekaToggle(chatThinking, false)
      } else if (await agentThinking.isVisible().catch(() => false)) {
        await agentThinking.setChecked(false)
      }
      await this.settings.close()
    })
  }

  /**
   * Select Assistant with every capability off and one MCP server (its mcp.json displayName)
   * ticked, so any tool call is that server's. Assistant starts the server on the turn.
   * Returns false when Assistant or the server is not offered here.
   */
  async enableMcpServer(displayName: string): Promise<boolean> {
    if (!(await this.prepareAgentPreset(undefined, AppDriver.MCP_CONTEXT))) return false
    return test.step(`Give Assistant only the "${displayName}" server`, async () => {
      await this.settings.open('Attributes')
      await this.assistant.enforceCapabilities([])
      const enabled = await this.assistant.enableMcpServer(displayName)
      await this.settings.close()
      return enabled
    })
  }

  /**
   * Public wrapper around the model-download dialog resolver for specs that drive a
   * turn directly (e.g. the MCP specs) rather than through runChatPreset. Skips the
   * test when the model is gated/unavailable in this environment.
   */
  async resolveModelDownloadOrSkip(what: string): Promise<void> {
    await this.resolveDownloadsOrSkip(what)
  }

  /**
   * Clear the model-download dialog if it popped up for the current turn, skipping
   * the test when the required models are gated/unavailable in this environment
   * (nothing to download without Hugging Face access). No-op when no dialog shows.
   */
  private async resolveDownloadsOrSkip(what: string): Promise<void> {
    const outcome = await this.downloads.resolve()
    test.skip(
      outcome === 'blocked',
      `Skipping: ${what} is gated / unavailable without Hugging Face access in this environment`,
    )
  }

  /**
   * Like {@link resolveDownloadsOrSkip}, but FAILS the test instead of skipping when
   * the model is gated/unavailable. Used by the Text-to-Speech flow, which must always
   * run to completion in this environment — a blocked download there is a real failure,
   * not an environment gap to skip past.
   */
  private async resolveDownloadsOrFail(what: string): Promise<void> {
    const outcome = await this.downloads.resolve()
    expect(
      outcome,
      `${what} is gated / unavailable — it must be downloadable for the Text-to-Speech test`,
    ).not.toBe('blocked')
  }

  /**
   * Resolve every download dialog that appears back-to-back. Creating a custom voice
   * pulls two checkpoints — voice design to invent the voice, the Base model to clone
   * it afterwards — so it raises one dialog after another and a single resolve would
   * leave the second one hanging.
   */
  private async resolveDownloadSequenceOrFail(what: string): Promise<number> {
    let resolved = 0
    // Bounded rather than `while (true)`: a dialog that keeps reappearing is a bug we
    // want to surface as a failure, not spin on.
    for (let i = 0; i < 4; i++) {
      const outcome = await this.downloads.resolve()
      expect(
        outcome,
        `${what} is gated / unavailable — it must be downloadable for the Text-to-Speech test`,
      ).not.toBe('blocked')
      if (outcome === 'none') return resolved
      resolved++
    }
    return resolved
  }

  /**
   * Wait for an agentic media turn (image/video) to finish, confirming the model-
   * download dialog each time the agent opens it mid-turn. Up-front resolution can't
   * work here: unlike the direct ComfyUI flows (submit → resolve → wait), the agent
   * only opens the dialog *after* it finishes reasoning and decides to generate —
   * which can outlast the dialog's appearance window — and may open it more than
   * once in a turn (e.g. a video step pulls several models). Skips the test when a
   * required model is gated/unavailable rather than hanging on an unconfirmable
   * dialog. Throws if the turn hasn't gone idle within `timeout`.
   */
  async waitForAgenticMediaTurn(timeout: number): Promise<void> {
    const deadline = Date.now() + timeout
    // Make sure the turn started before we start polling for idle, so we don't
    // return before the agent has even begun working.
    await this.main.expectTurnStarted()
    while (Date.now() < deadline) {
      if (await this.downloads.isOpen()) {
        const outcome = await this.downloads.resolve(deadline - Date.now())
        test.skip(
          outcome === 'blocked',
          'Skipping: a model needed for this generation is gated / unavailable without Hugging Face access',
        )
        continue
      }
      if (!(await this.main.isBusy())) return
      await this.main.pause()
    }
    throw new Error(`Agentic media turn did not finish within ${timeout}ms`)
  }

  /**
   * Drive one ComfyUI preset (Image Gen / Image Edit / Video): select it, load the
   * fixture image into every reference-image slot when the preset needs one, submit,
   * and assert the expected media (image / video / 3D model) is produced without a
   * generation error. Skips the test if the preset isn't available in the current
   * product mode.
   *
   * Note: for Image Edit presets the loaded input image is itself surfaced as a
   * "Generated result", so the image-count assertion there is a liveness check (the
   * workflow ran to completion without error) rather than a strict new-output count.
   */
  async runComfyPreset(opts: {
    mode: PromptBarMode
    preset: string
    output: ComfyOutput
    prompt?: string
    needsImage?: boolean
    /** Outpaint: compose its canvas in the editor after loading the reference image. */
    outpaint?: boolean
    timeout: number
  }): Promise<void> {
    const available = await test.step(`Select ${opts.mode} preset "${opts.preset}"`, () =>
      this.selectModeAndPreset(opts.mode, opts.preset))
    test.skip(!available, `Preset "${opts.preset}" is not available in this product mode`)

    // A smoke test proves the pipeline, not the picture: on an 8 GB GPU a full-size image can
    // take a quarter of an hour.
    await test.step('Generate small and in few steps', async () => {
      await this.settings.open('Attributes')
      await this.settings.useSmallestResolution()
      await this.settings.capInferenceSteps(AppDriver.SMOKE_IMAGE_STEPS)
      await this.settings.useSingleImageBatch()
    })

    if (opts.needsImage) {
      await test.step('Load the fixture image into the reference-image slot(s)', async () => {
        const filled = await this.settings.attachReferenceImages(FIXTURE_IMAGE)
        expect(
          filled,
          'preset should expose at least one reference-image input',
        ).toBeGreaterThanOrEqual(1)
      })
    }

    if (opts.outpaint) {
      await test.step('Compose the Outpaint canvas', () => this.settings.composeOutpaintCanvas())
    }

    await this.settings.close()

    await test.step(`Generate and expect ${opts.output} output`, async () => {
      await this.main.submitGeneration(opts.prompt)
      // First use of a preset downloads its models via the download dialog.
      await this.resolveDownloadsOrSkip(`the models for "${opts.preset}"`)
      await this.main.waitUntilIdle(opts.timeout)
      await this.main.assertNoGenerationError()

      const result =
        opts.output === 'image'
          ? this.main.generatedImages
          : opts.output === 'video'
            ? this.main.generatedVideos
            : this.main.generatedModels
      await expect(result.first()).toBeVisible({ timeout: 30_000 })
      expect(await result.count()).toBeGreaterThanOrEqual(1)
    })
  }

  /** Resolve once either the wizard or the running shell is on screen. */
  private async waitForWizardOrRunning(): Promise<boolean> {
    await expect(this.wizard.heading.or(this.shell.appSettingsButton)).toBeVisible({
      timeout: 120_000,
    })
    return this.wizard.isVisible()
  }
}
