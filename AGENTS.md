# AGENTS.md — AI Playground

Concise reference for AI coding agents working in this repository.

## Project Overview

Electron + Vue.js desktop app for AI inference on Intel GPUs. The Electron main process (the
"kernel") orchestrates the Vue renderer and several Python/native backend services (model
management, ComfyUI, llama.cpp, OpenVINO, speech, Channels, Hermes). Frontend and main-process
code live in `WebUI/`.

## Mandatory Rules

- Use **composition over inheritance** — never introduce new class hierarchies.
- Do **not** use classes unless extending an existing set of classes of the same type.
- Use **`type`** instead of `interface`, unless an interface is strictly necessary for implementation.
- **Sign off every commit** (`git commit -s`); the DCO check blocks a PR with any unsigned commit.
  `git rebase --signoff` only signs your own commits, and a rebase drops merge commits and their
  resolutions — rebase only unsigned commits after the branch's last merge, and check
  `git diff <old-tip> HEAD` is empty before `git push --force-with-lease`.
- **Comment only when it is extremely important**, and keep it to one line where possible.
  See [Comments](#comments).
- **Never auto-download model weights.** A backend's `set_up()` installs only its runtime. Weights
  download on demand — when the user has selected a preset/engine **and** tries to use it —
  through `permissions.requestDownload` (the desktop modal, or the in-channel question on a
  Channel turn). Mirror `qwen3TextToSpeech.ensureModelInstalled` /
  `speechToText.ensureWhisperReady`: check the model exists, then prompt. Selecting an engine must
  not download; Python sidecars run with `HF_HUB_OFFLINE=1`. A pre-grant (Settings → Permissions)
  can skip only the remote-turn question, never the desktop modal.
- **Keep the docs current.** When you change behavior described in a `docs/` file (see
  [Design docs](#design-docs)) or in this file, update it in the same commit. Record the small
  decisions you take — what we do and why — as one-line bullets in the matching doc. Don't
  document what is obvious from the code, tiny details, or history.

## Design docs

How things work and why, one doc per area. Read the one for the area you are changing.

| Doc                                                    | Covers                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `docs/architecture-as-landed.md`                       | Processes, persistence, common sequences                                       |
| `docs/architecture-target.md`                          | Target architecture; §8.2 holds parked follow-ups — don't re-open them as gaps |
| `docs/error-state-activity-architecture.md`            | Errors, boot/generation FSMs, artifact runner, activities, permissions         |
| `docs/e2e-testing.md`                                  | What belongs in e2e, running, writing and debugging Playwright tests           |
| `docs/local-inference.md`                              | Model catalog, sampling, llama.cpp flags, Pi request plumbing, context limits  |
| `docs/game-agent.md`                                   | Game Agent, Quick Coder, the game library and Arcade                           |
| `docs/agent-preset.md`                                 | The generic Agent preset                                                       |
| `docs/channels.md`                                     | Telegram / Slack / LAN chat, slash commands                                    |
| `docs/remote-kernel.md`                                | Thin client ↔ workstation over the LAN                                         |
| `docs/laminar-tracing.md`                              | Laminar traces of agent, chat and media runs                                   |
| `docs/vram-fit.md`, `docs/compute-resource-metrics.md` | VRAM catalog; GPU/host metrics                                                 |
| `docs/linux-intel-gpu-setup.md`                        | Intel GPU drivers on Linux                                                     |
| `docs/adr/`, `GLOSSARY.md`                             | Decisions and domain terms (see [Agent skills](#agent-skills))                 |

## Build / Dev / Test Commands

All commands run from the **`WebUI/`** directory.

```bash
npm install
npm run dev                  # dev server + Electron (predev fetches Electron + native addons)
npm test                     # all Vitest tests once
npx vitest run electron/test/adapters/hardware/deviceArch.test.ts   # one file
npx vitest run --testNamePattern "getDeviceArch"                    # by name
npm run verify:pi            # Pi coding-agent integration smoke (no model call)
npm run lint                 # ESLint with auto-fix   (lint:ci = check only)
npm run format               # Prettier               (format:ci = check only)
npm run typecheck            # vue-tsc + tsc -p tsconfig.node.json
npm run lint:python          # Ruff + Bandit via uvx, CI's pinned versions, whole repo
npm run fetch-external-resources && npm run build   # Windows installer
```

Python tests are stdlib `unittest`:

```bash
python -m unittest discover -s home-agent/tests   # Channels transports (real sockets, ~5s)
python -m unittest discover -s service/tests      # model-management backend
```

## Tests

- **Vitest**, `node` environment, `**/*.test.ts` (not `.spec.ts`). `@` → `WebUI/src`, and only the
  `electron/` prefix maps to `WebUI/electron/` — a bare `electron` import is the npm package, so
  mock it with `vi.mock('electron', ...)`.
- Most tests live in `electron/test/` (mirroring source folders, renderer stores included); some
  sit beside source under `src/`.

### E2E tests (Playwright, real Electron) — `WebUI/e2e/`

Drives the **real compiled Electron app** and really installs backends, so runs take minutes.
Config `playwright-e2e.config.ts`, files `*.spec.ts`. `vite --mode test` serves only the renderer;
the fixture launches the built main (`dist/main`, built on demand) against it via
`VITE_DEV_SERVER_URL`. **What belongs in an e2e test**, and the details behind everything below:
`docs/e2e-testing.md`.

**E2E tests are expensive.** Extend an existing spec where it already reaches the state you need
rather than adding one, keep AI calls to a minimum, and use the smallest model, short prompts and
light work (small, few-step generations; dummy workflows when only the plumbing is under test).

**"Smoke test" means `npm run e2e:fast`.** When a change asks to be smoke-tested — a dependency
bump, a backend change, anything a unit test wouldn't catch — run it yourself and report the
result. Don't ask the user to run it, and don't substitute `npm test` or `--list`.

| Script                                         | Runs                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------- |
| `e2e:fast`                                     | `agentic-smoke.spec.ts` only (install + haiku turn + one image turn) |
| `e2e:full`                                     | all but the quick smoke, `@hermes`, `@guide`; random backend/test    |
| `e2e:llama` / `e2e:openvino`                   | pinned backend (`E2E_BACKEND`), no `@heavy`                          |
| `e2e:llama:heavy` / `e2e:openvino:heavy`       | `@heavy` only on that backend                                        |
| `e2e:hermes:{llama,openvino}[:heavy]`, `:full` | the Hermes suite (`e2e/hermes/`), split the same way                 |
| `e2e:guide`                                    | the Getting Started guide's exercises (`e2e/guide/`, `@guide`)       |

Tags: `@heavy` skips below 16 GB GPU memory (`skipIfTooHeavy()` in `e2e/hardware.ts`, call at
describe scope; set `E2E_GPU_MEMORY_GB` on Intel shared memory). `@openvino` needs OpenVINO (gated by
`skipOpenVinoOnNvidia`). `@llamacpp` marks a backend-free test that runs once, in the llama.cpp
scripts. Chat tests take their backend from `chooseChatBackend` (`e2e/chatBackend.ts`); on NVIDIA
it is always llama.cpp. On an Intel machine with 16 GB+ it is OpenVINO, running Qwen4-35B-A3B
(`LARGE_INTEL_CHAT_MODEL`).

**Before every run, make sure nothing else is running.** Only one app instance can run per
userData folder (single-instance lock), so a second launch attaches to the first and both
misbehave:

```bash
tasklist | grep -i electron                                  # any Electron, incl. orphans
netstat -ano | grep LISTEN | grep -E ':(5173|25413)'         # the test dev server
```

Never run two e2e invocations, or e2e beside a manually launched app. "No Electron windows
appeared", or a blank window with `chrome-error://chromewebdata` failing to load
`127.0.0.1:<port>`, means a stale instance: close every Electron and rerun.

**Isolation.** Tests are serial (`workers: 1`) and each launches and closes its own Electron on
the `ai-playground-e2e` userData (`E2E_USER_DATA_DIR`, `e2eUserDataDir.ts`), with
`AIPG_USER_DATA_ROOT` pointing the Documents data inside it, so no dev setting leaks in. Delete
that folder for a clean slate. `remote-kernel.spec.ts` runs two instances on separate seeded
userData folders.

**Structure.** `fixtures.ts` launches; `AppDriver` (`appDriver.ts`) is the entry point (`wizard`,
`shell`, `main`, `settings`); page objects live in `pages/`. Keep flows on the driver and page
objects, not inlined in specs.

**Rules:**

- **Start every test with `await app.installAllBackends()`** — idempotent, and ends on a new
  Session so no test inherits another's turns.
- **Hardware Mode is pinned per launch** (`productMode` in the dev settings overlay): `agent-box`,
  or `nvidia` on NVIDIA. Override with `test.use({ productMode: 'studio' })` or `E2E_PRODUCT_MODE`.
- **Selectors = role + accessible name/text only** (`getByRole`, `getByText`, `getByLabel`). No
  test-ids, CSS classes, `#id`s, xpath or ancestor walking. If an element has no accessible name,
  add minimal ARIA to the component (`role="group"` + `aria-label`, `aria-label` on the control)
  — see `SetupWizardRow.vue`, `BackendOptions.vue`.
- **Parametric over per-element**: locate a backend's controls by name (`Enable <name>`,
  `<name> options`). Type backend params as `BackendDisplayName` (`backends.ts`), never `string`;
  import app types with `import type` only.
- Use `test.step(...)`, long timeouts for installs (`SetupWizardPage.INSTALL_TIMEOUT`) and turns
  (`TEXT/IMAGE/VIDEO_TIMEOUT`), and don't over-engineer cleanup — each test gets a fresh app.

**Domain gotchas:**

- **Installing is one button**: enable each backend's toggle, then "Install & Continue".
  Deactivate with the toggle (`wizard.disableBackend('Channels')`), and re-disable on every wizard
  open — reopening re-enables installed backends. Channels left enabled divert the wizard to their
  setup page. On NVIDIA, OpenVINO's toggle is disabled — check `wizard.isAvailable(name)`.
- **Version updates** are "Update to <version>" in a backend's gear menu, shown only when
  installed ≠ pinned.
- **"Agentic mode"** is the Assistant Mode with the Assistant preset:
  `MainPage.selectPreset('Assistant', preset)`. Mode buttons sit in `role="group"` "Mode", because
  the Assistant preset card is also a button named "Assistant".
- **Turn completion**: the Send button (`aria-label="Send"`) disappears during a turn;
  `MainPage.waitUntilIdle(timeout)` waits for it. The default chat model reasons, so text turns
  need minutes. Result locators are on `MainPage`.
- **Settings are Session tabs** (Viewport, Inferencing, Attributes, Artifacts, Agent Schedules):
  `sessionTabPanel` / `showSessionTab` (`pages/uiControls.ts`), or `SpecificSettingsPage.open(tab)`
  / `close()`.
- **The VRAM warning is handled globally** in the `window` fixture with `page.addLocatorHandler`
  (it can fire on a mode switch, before any step you control). A handler's trigger must disappear
  or the action fails — use `noWaitAfter: true` for anything that lingers, and note that any
  assertion can trigger a handler.
- **The model-download dialog** opens on a preset's first use; `AppDriver` clears it at every
  send point (`DownloadDialogPage.resolve()`), and gated models `test.skip`.
- Every launch forces English and the Classic prompt bar; `globalTeardown.ts` deletes the run's
  Sessions.
- **Per-preset tests** (`preset-*.spec.ts`) go through `AppDriver.runChatPreset` /
  `runComfyPreset`, which skip presets absent in the product mode. Reference images load
  `e2e/fixtures/input.png` ("Load Image: <field>"); attachments use "Attach image or document".
- **"Close" is ambiguous** — the window's X is `title="Close"` and quits the app. Scope closes to
  their dialog, or prefer a uniquely named button.
- **Teardown answers the close question**: with In-flight Work, quitting asks first and
  `closeApp` clicks Quit. A test asserting on that dialog must answer it itself.
- **Channel config persists in `safeStorage`**, across tests: drive every value you assert.
- **LAN chat page**: `/new` and `/load` repaint it, so wait for reply text (`sendAndAwaitText`),
  not a bubble count. Bubble names are in `localWebBrowser.ts`.

**Before claiming e2e changes work:** `npm run typecheck` (covers `e2e/`) and
`npx playwright test --config playwright-e2e.config.ts --list`.

## Code Style

Prettier, EditorConfig and ESLint (`WebUI/eslint.config.ts`) enforce formatting: no semicolons,
single quotes, 2 spaces, 100 columns. Prefix unused variables with `_` (names ending in `Schema`
are exempt).

### Comments

Default to none. Write one only when a reader would otherwise get it wrong — a non-obvious
constraint, a workaround for external behaviour, or why an obvious approach was rejected. Keep it
to a line or two. Don't restate the code, narrate a change, or explain a tool's documented
behaviour.

### Vue Components

- `<script setup lang="ts">`, `defineProps<{ ... }>()`, `defineEmits<{ ... }>()`.
- PascalCase file names; single-word names are allowed.
- **Icons**: Heroicons (`@heroicons/vue/24/outline` / `24/solid`) for new UI. Add a mask to
  `src/assets/css/svg.css` only for a glyph Heroicons lacks.
- **Tooltips**: the shadcn wrappers in `src/components/ui/tooltip`, never a native `title` for new
  hover copy. One `TooltipProvider` per region with `:delay-duration="200"` (`0` only for the
  prompt-bar status chips); `TooltipTrigger as-child` around the control, which keeps its
  `aria-label` when the visible text is not the tip.

### Pinia Stores

- Setup syntax `defineStore('name', () => { ... })`, camelCase files in
  `WebUI/src/assets/js/store/`, `use` prefix, HMR via `import.meta.hot.accept(acceptHMRUpdate(...))`.
- `{ persist: true }` where needed; persisted properties must be returned.
- **Instantiate other stores at the top** of the setup function / `<script setup>` with a regular
  import. Never dynamic `import()` or `useX()` inside nested functions.
- Plain-object `ref<Record<…>>` state survives HMR only through `preserveStateAcrossHmr`
  (`src/assets/js/piniaHmrStatePreservation.ts`) — Pinia's hot merge would drop its entries and
  persistence would save the empty map. Don't remove it.
- Central stores: `errors` (the error sink), `activities` (the busy/progress sink),
  `permissionGrants` (reviewable consent grants). The rest: read `store/`.

### Naming and imports

PascalCase components and types, camelCase files/functions/stores, kebab-case backend service
names (`'ai-backend'`), snake_case Python modules. Imports: external packages, stores, components,
utilities.

### Error Handling

Details and reasons: `docs/error-state-activity-architecture.md`.

- Report every renderer error through the sink: `useErrors().report(err, overrides)`. Never
  `toast.error(...)` or a bare `console.error` on an error path. Main reports via `emitFailure` on
  the kernel bus.
- For a new, well-defined failure build a typed `AppError` with `createAppError({ category, code,
userMessage, surface, ... })` (`src/assets/js/errors/appError.ts`); a caught `unknown` can go
  straight to `report()`.
- `surface`: `toast` (default) shows it; `inline` / `silent` show nothing because the caller renders
  it or it is background work (e.g. Channel traffic).
- A user's cancel is `createCancellation()` — check `isCancellation(err)` and stop quietly; it never
  toasts.
- Long-running work reports an Activity (`useActivities().track(...)` or `begin`/`update`/`end`;
  main-side tools `trackChatToolActivity`), nested with `parentId`.
- Every consent prompt goes through the permissions verbs (`requestDownload`,
  `requestVramWarning`, `notify`); never use the dialog store from inference or download code.

## Where code goes

```
WebUI/
  electron/        # main process — main.ts/preload.ts are the composition root only
    kernel/        # bus, orchestrator (GPU queue), shutdown, install roots, settings schema, IPC registries
    persist/       # kernel-owned user-data files: where and how they are written
    session/       # Session Folder, History, Session Update, Harness Sessions, turn ledger
    chat/ agent/ artifact/ permissions/ channels/ rag/   # capabilities
    observability/ # logger, Laminar
    adapters/      # I/O: backends/, install/, hardware/, vram/, mcp/, cloud, updates, web browser
    test/          # tests mirror the source folders
  src/             # Vue app: components/, views/, assets/js/store/ (Pinia), lib/, types/
  external/        # models.json, bundled resources
  e2e/
service/           # Python Flask model management (NOT inference)
home-agent/        # Channels transports (Python)
hermes-agent/ qwen3-tts/ whisper-backend/ device-service/ backend_shared/ comfyui-deps/
modes/             # per-product-mode presets
docs/
```

- Capability logic → `chat/`, `agent/`, `artifact/`, `permissions/`, `channels/`.
- Anything a Session owns → `session/`; it reaches disk only through `persist/sessionFiles.ts`,
  `persist/sessionMediaFiles.ts`, `persist/sessionGroupsFile.ts`.
- Anything that writes a user-data file → `persist/`. Child processes, HTTP, OS probing, git →
  `adapters/`. Bus, GPU queue, install roots, machine settings → `kernel/`.
- `main.ts` only wires things together; it doesn't grow helpers.
- Domain and kernel may import adapters; **adapters must not import `main.ts`** — machine settings
  live in `electron/kernel/localSettings.ts` for that reason.

## IPC (channel manifest)

Every IPC channel is one row in `WebUI/src/types/ipcChannels.ts` (name, args, result, direction,
owner, docs). Add a channel **row-first**, then follow the compile errors:

1. The owner's registry in `electron/kernel/registries/*.ts` (`satisfies`-exhaustive; flat
   channels go in `core.ts`) names the missing handler.
2. `preload.ts`'s `satisfies ElectronApi` object names the missing member and its shape.
3. The renderer type comes for free (`env.d.ts`).
4. Classify the row in `src/types/ipcRouting.ts` for the remote kernel — see
   [Remote kernel](#remote-kernel).

No raw `ipcMain.handle` / `ipcMain.on` / `webContents.send` / `ipcRenderer.*` outside the kernel;
`electron/test/kernel/ipcChannelRegistration.test.ts` enforces it, and that every `push` row has a
preload listener. The one exception is the kernel stream (`kernel:event`), hand-wired on purpose.

Handlers return what their row declares: raw data or an `IpcOk | IpcFail` envelope
(`IpcMutationResult`, `IpcDataResult<T>`, `IpcOkWith<...>`); main builds failures with
`ipcFail(e)` / `ipcErrorText(e)`. Python backends return `{"code": 0, "data": ...}` or
`{"code": -1, "message": ...}`.

## i18n (English is the source of truth)

`WebUI/src/assets/i18n/`: `en-US.json` plus 12 locales. Whenever you add, change or remove a key
in `en-US.json`, make the same change in all 12 in the same commit — a changed English value is
re-translated everywhere. Every locale has exactly the English key set and the same `{placeholder}`
tokens per key; `src/assets/i18n/parity.test.ts` checks both. Don't translate product/technical
names (`AI Playground`, `ComfyUI`, `HuggingFace`, `MCP`, `GPU`, `vRAM`, `OpenVINO`, `INT4`,
`KV Cache`, model ids, `Image Gen` / `Image Edit`). Files are UTF-8 with raw non-ASCII, 2-space
indent, trailing newline.

## CI

| Workflow              | Runs                                | When                       |
| --------------------- | ----------------------------------- | -------------------------- |
| `eslint-prettier.yml` | `lint:ci`, `format:ci`, `typecheck` | every push / PR            |
| `test.yml`            | `npm test`, `verify:pi`             | every push / PR            |
| `ruff.yml`            | Ruff, whole repo (`ruff.toml`)      | every push / PR            |
| `bandit.yml`          | Bandit (`bandit.yaml`)              | push / PR to `main`, `dev` |
| `trivy.yml`           | Trivy vulnerability scan            | push / PR to `main`, `dev` |

---

## Architecture Quick Reference

### Navigation (no Vue Router)

- `App.vue` switches on `globalSetup.loadingState`: `verifyBackend` → `setupWizard` → `loading` →
  `running` | `failed`.
- Once running, the main area is **one view in every mode**: `SessionTimeline.vue`, the open
  Session's timeline, never remounted by a mode or preset switch. `sessionTimelineItems()`
  (`src/lib/sessionTimeline.ts`) lays live turns (chat, Harness Sessions, media runs, audio) over
  the saved timeline. Messages render through `SessionMessage.vue`. Mode only decides the edges:
  prompt-bar submit/cancel (`src/lib/useModePromptHandlers.ts`), the Game Agent bar, empty states.
  `Chat.vue` remains only for a chat while no Session is open.
- Modes map to preset categories (`chat`, `audio`, `create-images`, `edit-images`,
  `create-videos`); `chat`, `agent` and `audio` run on `chat`-type presets.
- `SessionTabView.vue` holds the tabs: Viewport (timeline + `PromptArea.vue`), Inferencing and
  Attributes (`ModeSettingsTab.vue` → `Settings<Mode>Inferencing` / `Settings<Mode>Attributes` on
  `SettingsTabLayout.vue`), Artifacts, Agent Schedules — `sessionTabs()` in
  `src/lib/sessionTabs.ts`. App Settings is a dialog (`AppSettingsDialog.vue`). Agents are made
  and scheduled in the Agent Library overlay (`views/AgentLibrary.vue`), never in a Session.
- **The preset picks the render mode** (`presetToMode()`, `src/lib/presetModes.ts`): a chat preset
  with `agentPreset: true` (Assistant, Game Agent, Quick Coder, Overview Agent) runs on the agent
  harness (Pi); others run on the chat turn engine. Assistant keeps the chat UI on top
  (`hasChatAffordances`).
- The prompt bar lists one Assistant Mode for every conversational preset, then the Agent group,
  saved Agents and "Manage Agents…" — `promptBarModel()` (`src/lib/promptBarModel.ts`),
  `listModeFor()`. The Classic bar (`ClassicBottomBar.vue`) flattens it into one row. A New
  Session starts on its source Session's preset, else Assistant unless gated (`newSession()`).

### Backend services (dynamic ports)

Managed by `electron/adapters/backends/apiServiceRegistry.ts`; each picks the first free port in
its range.

| Service              | Ports       | Health             | Purpose                                                              |
| -------------------- | ----------- | ------------------ | -------------------------------------------------------------------- |
| `ai-backend`         | 59000-59999 | `/healthy`         | Model download/management (`service/web_api.py`) — **not** inference |
| `home-agent-backend` | 58000-58999 | `/healthy`         | Channels transports (`home-agent/`)                                  |
| `qwen3-tts-backend`  | 57000-57999 | `/healthy`         | Qwen3 text to speech                                                 |
| `whisper-backend`    | 56000-56999 | `/healthy`         | Whisper speech to text                                               |
| `hermes-backend`     | 55000-55999 | `/health`          | Hermes agent harness                                                 |
| `comfyui-backend`    | 49000-49999 | `/queue`           | Image/video/3D workflows                                             |
| `llamacpp-backend`   | 39000-39999 | `/health`          | GGUF inference (`llama-server`: LLM + embedding)                     |
| `openvino-backend`   | 29000-29999 | `/v2/health/ready` | OVMS inference (LLM + embedding + transcription)                     |

### Communication

1. **IPC** (renderer ↔ main) for all service lifecycle (`ensureBackendReadiness`, setup, devices)
   and every request. Main's **notifications** cross one ordered kernel stream (`kernel:event`,
   monotonic `seq`, `electron/kernel/kernelBus.ts`); a renderer hydrates listener-first from
   `kernel:getSnapshot` (`src/assets/js/projection/kernelProjection.ts`) and applies events above
   the snapshot's sequence.
2. **Inference runs in main.** Chat turns (`chat:submitTurn` → `electron/chat/turnEngine.ts`, chunks
   back as `chat-chunk` events), agent turns (Pi, `electron/agent/`), media runs (`artifact:run` →
   `electron/artifact/runner.ts`). A main-side tool that needs the window asks over `chat:ask`.
   The renderer still calls Flask `/api/*` directly for model management.
3. **Utility process** for RAG document processing (`electron/adapters/backends/langchain.ts`).

**Closing the app**: every close goes to `electron/kernel/closeCoordinator.ts`, which quits when
there is no In-flight Work and otherwise asks the window (`lifecycle:askClose`). There is no
background mode — Schedules and Channels run only while the app is open.

### Local inference

Details and reasons: `docs/local-inference.md`.

- A new `models.json` field must be added to `ModelSchema` (`src/types/shared.ts`) and copied
  through `models.ts`, `textInference.ts`, `models/library.ts` and `modelLibrary.ts` — Zod strips
  unknown keys and each builder copies field by field.
- Per-model llama-server flags go in `models.json` `llamaCppArgs` (spliced before the user's, so
  theirs win; OVMS ignores it). Thinking caps are `--reasoning-budget` there, not a request field.
- Don't add `--reasoning-preserve`, and don't add `--spec-default` to an MTP model without
  comparing draft/accept counters.
- Never rewrite mid-prompt history (dropping reasoning, re-summarizing, renumbering tool ids) — it
  forfeits the KV cache every step.
- Agent sampling reaches requests through the `before_provider_request` extension in
  `electron/agent/piSampling.ts`; tests assert on recorded request bodies.
- Never cache the local LLM endpoint — the server can change port mid-turn; resolve it per
  request (`piLocalEndpoint.ts`).
- Small windows need `piCompaction.ts` / `piOutputBudget.ts`: an agent turn that silently stops
  at 8k–32k is a budget problem, not dropped context.

### Settings, feature gates and developer controls

- **`settings.json`** (`LocalSettingsSchema`, `electron/kernel/localSettings.ts`) is machine-level,
  read by main, survives a renderer wipe: demo mode, `languageOverride`, `productMode`,
  `disabledBackends`, devices, backend launch flags + version pins, `huggingfaceEndpoint`, and
  `showDebugSettingsInUI`, the only gate on the debug controls.
- **`preferences.json`** (kernel-owned, one section per store, via `src/lib/fileBackedPreferences.ts`)
  holds per-user preferences. Active preset names stay Pinia-persisted because boot reads them
  synchronously.
- **Settings → Developer**: keep models loaded and dev console on startup are always visible;
  verbose agent logging, dummy media workflows, simulate aiDAPTIV Cache Memory, OEM vendor
  override, remote repository and OpenVINO image-gen devices need `showDebugSettingsInUI`.
- **Developer mode** = `npm run dev` or `showDebugSettingsInUI`: `isDeveloperMode()`
  (`electron/kernel/developerMode.ts`) in main, `developerMode()` (`store/debugSettings.ts`) in
  the renderer. It unlocks the test LLM, dummy workflows and the real-shell folder option — main
  also clamps `unsandboxed` to `false` outside it, since stale per-folder opt-ins stay persisted.
- DevTools follow `openDevConsoleOnStartup` (default: on when unpackaged). Verbose agent logging is
  a setting; `AGENT_DEBUG` stays only as a one-launch override.

### Feature → file map

- **Chat / agent turns**: `views/SessionTimeline.vue` → stores `openAiCompatibleChat`,
  `textInference`, `agentMode*` → `electron/chat/turnEngine.ts` / `electron/agent/`.
- **Media**: `src/assets/js/artifact/runArtifact.ts` → `artifact:run` → `electron/artifact/runner.ts`;
  in-turn media via `electron/kernel/orchestrator.ts` (`agent/capabilities/mediaDirect.ts`,
  `chat/chatComfyTool.ts`, `chat/mediaAgentRunner.ts`, `artifact/inProcessComfy.ts`).
- **Speech**: every driver goes through `src/assets/js/speech/speechIO.ts`, the one engine seam;
  drivers import no TTS/STT store. Main-side tool bodies: `electron/chat/chatSpeechTools.ts`,
  `electron/agent/capabilities/mediaSpeech.ts` (over `chat:ask`).
- **Download consent / VRAM warnings**: `src/assets/js/permissions/permissions.ts`.
- **Models**: store `models` → `loadModels` / `getDownloaded*` IPC → Flask `/api/*`.
- **Settings UI**: `AppSettingsDialog.vue`; per-Session preset settings bound by
  `store/sessionSettings.ts`.
- **Presets**: `PresetSelector.vue`, `VariantSelector.vue` → stores `presets`, `presetSwitching`.
- **Service management**: `ComponentPanel.vue` (Setup Wizard panel) → `setupWizard` /
  `backendServices` → `electron/adapters/backends/*`.

### Subsystems

#### Game Agent and Quick Coder

Details and reasons: `docs/game-agent.md`.

- `game.js` stays a classic `<script src>`, never `type="module"` — Play opens games over `file://`.
- Play-test with the injected probe (`browser {"action":"probe"}`), not screenshots.
- During an agent turn, derive "the active preset" from `agentMode.activeAgentPreset`, never the
  live active preset — the user can click another preset mid-turn.
- Changing agent preset by hand always starts a blank session; only `offer_game_agent` moves a
  game between presets (under `movingSession`).
- Arcade and shipped samples are Acer-only (`oemBranding.showsArcade`); wording comes from
  `oemBranding`, never a hardcoded "Acer".
- Quick smoke: ask Game Agent for a trivial game with `Dummy Image (test)` for the cover, then
  Play. For Acer branding set Settings → Developer → OEM vendor override and restart.

#### Channels

Details and reasons: `docs/channels.md` (and ADR 0010). The internal service is still named
`home-agent-backend` (`home-agent/`).

- Main reads and routes every Channel message (`electron/channels/channelHost.ts`); the window
  serves Session calls over `windowPort.ts` ↔ `src/lib/channelWindowPort.ts` and keeps download
  consent and voice.
- **A slash command lives in five places** — miss one and a platform silently drops it:
  1. the router's `ChannelCommand` (plus a `ChannelCallback` for its buttons) in
     `store/channels/`;
  2. its `/help` wording in `src/lib/answerRouterWording.ts` + a `CHANNEL_HELP_*` key in every
     locale;
  3. `CHANNEL_COMMANDS` / `COMMAND_CALLBACKS` in `home-agent/channels/commands.py`;
  4. `slash_commands` in `SlackSetupSteps.vue`'s manifest;
  5. the `COMMANDS` menu in `home-agent/channels/local_web_app_html.py`.

  A command that works in LAN chat proves nothing about Telegram or Slack.

- A new outbound action updates the `channel:send` manifest row and `SEND_ACTIONS` in
  `home-agent/channels/actions.py` (the Python side is by hand).
- The LAN chat page is a raw HTML string with no build, types or lint: verify it in a browser and
  `node --check` the extracted `<script>`. Only `formatBotText` output may reach `innerHTML`. Keep
  the `# nosec B104` justification on its `0.0.0.0` bind.
- Drive Channels by hand with LAN chat (no credentials needed); `/help`, `/sessions`, `/load` and
  `/new` need no model.

#### Remote kernel

A preview, visible on every install (ADR 0024): one AI Playground renders another's kernel over
the LAN (Settings → App → Remote inference). Protocol, pairing and reasons: `docs/remote-kernel.md`.

- Classify every new manifest row in `src/types/ipcRouting.ts` (`local` / `remote`; pushes
  `local` / `broadcast` / `driver`) — the build fails until you do.
- A handler that reads `event.sender` stays `local`: a remote call's sender is the workstation
  window. Use `remoteCallerOf(event)` to recognise a peer.
- A new `driver` push (one that makes a renderer execute work) carries its turn/run id
  (`PUSH_WORK_KEYS`), and the call starting the work declares it (`DRIVER_WORK_KEYS`), or the push
  lands on the workstation window.
- A `remote` row that would open, reveal or play something on "the" desktop, or send a client
  path, needs a thin-client override (`kernel/remoteKernel/thinClientOverrides.ts`); if it can't
  work on a client, refuse with `OPENS_ON_WORKSTATION` and wrap the control in
  `WorkstationOnly.vue`.
- Send bytes, never a client path (`ragDocuments:upload`, `agentMode:importAttachment`).
- A new preference section is the workstation's unless it only describes this device's look or
  behavior (`DEVICE_PREFERENCE_SECTIONS`).
- A thin-client device starts no backends, reaps no orphans, fires no Schedules and polls no
  Channels (`isThinClientDevice()` in main, `isThinClient()` in the renderer).

#### Laminar tracing

Off unless `WebUI/external/laminar.dev.json` or `laminar.localhost.json` exists (in an installed
build: its `resources` folder). Setup, attributes and reasons: `docs/laminar-tracing.md`.

- Never ship a config; every tracing failure logs a warning and leaves tracing off.
- Keep `initLaminarTracing()` in main before the first Pi session — the Pi extension's own init
  passes only `baseUrl` and its spans would go to the wrong ports.
- The stamping span processor stays a plain wrapper; `Laminar.initialize` discards a
  `LaminarSpanProcessor` subclass.
- Tracing lives entirely in main (`electron/observability/`): `@lmnr-ai/lmnr` is a Node library
  and cannot run in the renderer. ComfyUI work shows only as its media tool span's duration.
- A nested AI SDK run inside a media tool call calls `markDelegatedMediaRun()` first, or it becomes
  a separate trace.
- New attributes are `aipg.*`, stamped in `laminarAttributes.ts`; anything the Traces list must
  filter or sort on goes in trace metadata.
- Agent identity is read per span from the remembered agent preset, never the live active one.

---

## Running and verifying

### Linux / cloud VMs (Cursor Cloud)

```bash
cd /workspace/WebUI
npm run fetch-external-resources   # once; otherwise "UV executable not found"
DISPLAY=:1 npm run dev             # Xvfb already runs on :1; dev server on :25413
```

All backends run on Ubuntu x64 (packaged builds: Ubuntu 24+). llama.cpp uses the Vulkan build when
a Vulkan loader is present, else CPU; ComfyUI uses `xpu` with the Level Zero runtime, else `cpu`;
OVMS uses the system Python. Install Intel GPU drivers first:
`docs/linux-intel-gpu-setup.md`. Model downloads redirect through `cas-bridge.xethub.hf.co`, which
must be in the VM's egress allowlist (changes apply to new VM sessions only).

### Testing inference end-to-end

In developer mode the models store injects a small test model, `LFM2.5-350M-Q4_K_M.gguf`
(not in `models.json`). Install the backends, pick it in the Inferencing tab, send a
message, and confirm the download. Its 1024-token window is too small for the Pi-backed presets
(one-token replies) — demo those with Qwen3.5-4B, thinking off.

### Dummy media workflows

In developer mode `store/devPresets.ts` injects four ComfyUI presets that return placeholder media
instantly using only core nodes — no models, custom nodes or downloads — to smoke-test the media
plumbing. The developer setting **Use dummy media workflows** (`forceDummyMediaWorkflows`) offers
the assistant nothing else; without it, ask for them by name.

| Preset                  | Mode / tool category        | Output              | Graph                                      |
| ----------------------- | --------------------------- | ------------------- | ------------------------------------------ |
| `Dummy Image (test)`    | Image Gen / `create-images` | solid-colour PNG    | `EmptyImage` → `SaveImage`                 |
| `Dummy Edit (test)`     | Image Edit / `edit-images`  | colour-inverted PNG | `LoadImage` → `ImageInvert` → `SaveImage`  |
| `Dummy Video (test)`    | Video / `create-videos`     | solid-colour mp4    | `EmptyImage` → `CreateVideo` → `SaveVideo` |
| `Dummy 3D Model (test)` | Image Edit / `edit-images`  | placeholder `.glb`  | `Load3D` → `SaveGLB`                       |

- Prompts are ignored ("No key found for setting prompt" is harmless); width, height and batch size
  are wired. The edit dummy inverts colours, proving the source image reached ComfyUI.
- The 3D dummy's fixtures (a tiny `.glb` and preview PNG) are generated and uploaded before each
  3D dummy run by `ensureDummyFixtures` (`electron/artifact/runner.ts`); its `Load Image` node is
  deliberately unconsumed, to keep the "needs a source image" contract.

## Agent skills

### Issue tracker

Issues and specs are local markdown files under `.scratch/<feature>/`. See
`docs/agents/issue-tracker.md`.

### Triage labels

The five default triage roles, each label string the same as its role name (`needs-triage`,
`needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), recorded as a `Status:` line in
each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: the root `GLOSSARY.md` and the ADRs in `docs/adr/`. See `docs/agents/domain.md`.
