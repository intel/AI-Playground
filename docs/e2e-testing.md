# E2E testing (Playwright, real Electron)

> Keep current: when you change behavior described here, update this file in the same commit.

`WebUI/e2e/` drives the real compiled Electron app against a Vite-served renderer, installs real
backends and runs real models, so one test takes minutes. It exists for what crosses process
boundaries; everything else belongs in Vitest. All commands run from `WebUI/`.

## What belongs in an e2e test

- **Flows no unit test can reach** — real backend install and version updates, real model turns
  on llama.cpp/OpenVINO, ComfyUI generation, the LAN chat page's own JS against the Python server,
  remote-kernel pairing between two app instances, MCP servers reaching a turn.
- **One smoke test per shipped preset** — chat, image and video presets are data-driven lists in
  `preset-*.spec.ts`, speech and game presets have their own; a broken preset fails by name.
- **Product promises about visibility** — what a Hardware Mode hides or offers
  (`product-mode.spec.ts`), and app chrome a user relies on (`app-shell.spec.ts`).
- **Regressions that only showed up end to end** — a turn that will not stop, a queued message
  lost on reload, a download dialog that reappears; pin them where the flow already lives.
- **Not in e2e:** logic you can call directly (routers, schemas, rewriters, stores, main-process
  modules) — test it in Vitest under `electron/test/`. Anything that needs a mocked renderer or
  backend is a unit test, not an e2e test.
- **New preset** → add a case to the matching `preset-*.spec.ts` list, flagged `heavy` if the app
  gates it behind its high-memory warning. **New backend** → add it to `BACKEND_DISPLAY_NAMES`
  (`backends.ts` fails to compile until you do) and to `BACKENDS` if the suite should install it.
- **New capability or surface** → extend the spec that already launches into that state (one long
  test with `test.step`s, as `component-manager.spec.ts` and `model-management.spec.ts` do)
  rather than paying for another launch and install.
- **Keep it cheap** — every test costs a launch, often an install and minutes of inference:
  - extend an existing spec whenever it already reaches the state you need, rather than adding one;
  - keep AI calls to a minimum — one turn that proves the path, not several that prove the same;
  - use the smallest model that clears the preset's gates (the small agent model `AppDriver`
    pins, the smallest catalog LLM in `model-management.spec.ts`), and short prompts;
  - generate small and in few steps, and use the dummy workflows (`Dummy Image (test)`, …) when
    the test is about plumbing rather than a real model's output.
- **Tag by what it needs:** `@heavy` for 16 GB+ GPUs, `@openvino` for OpenVINO-only, `@llamacpp`
  for backend-free tests that should run once, `@hermes` (under `e2e/hermes/`) for the Hermes
  harness, `@guide` (under `e2e/guide/`) for the Agent Box Getting Started exercises, which use the
  guide's own models and presets, or small ones on a GPU under 16 GB (`guideProfile.ts`), and
  stand in LAN chat for its Telegram/Slack Channel.
- **A change that asks to be smoke-tested** (dependency bump, backend change, anything a unit test
  would not catch) → run `npm run e2e:fast` yourself and report the result; `npm test` or
  `--list` is not a substitute.

## Running

| Script                                         | Runs                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| `e2e:fast`                                     | `agentic-smoke.spec.ts` only: install, a haiku turn, one image turn     |
| `e2e:full`                                     | all but the quick smoke, `@hermes` and `@guide`; random backend/test    |
| `e2e:llama` / `e2e:openvino`                   | pinned via `E2E_BACKEND`; excludes `@heavy` and the other backend's tag |
| `e2e:llama:heavy` / `e2e:openvino:heavy`       | `@heavy` only, on that backend                                          |
| `e2e:hermes:{llama,openvino}[:heavy]`, `:full` | the `@hermes` suite, split the same way                                 |
| `e2e:guide`                                    | the `@guide` suite (`e2e/guide/`): the Getting Started exercises        |

- `e2e:full` excludes the quick smoke — so backends are not installed twice in one run.
- Chat tests take their backend from `chooseChatBackend` (`chatBackend.ts`): the pinned one
  (skipping if the preset does not offer it), else random, never OpenVINO on NVIDIA — the choice is
  recorded as a `backend` annotation so a failure says which ran.
- On an Intel machine with 16 GB or more (`E2E_GPU_MEMORY_GB`, else system RAM;
  `onLargeIntelMachine()`), an unpinned run takes OpenVINO and the agent, Hermes and guide tests run
  Qwen4-35B-A3B int4 (`LARGE_INTEL_CHAT_MODEL`) — the newest OpenVINO model, to be tried on real
  Intel hardware first.
- `@llamacpp` is excluded from the OpenVINO scripts — a backend-free test runs once per backend
  split, not twice.
- `E2E_VERBOSE=1` mirrors the renderer console; the main process's stdout/stderr is always mirrored
  — Playwright would otherwise discard a crash before the first window.
- Every test keeps a trace and a screenshot, pass or fail — rendering oddities in passing runs are
  worth inspecting (`npx playwright show-trace`).

## Environment & isolation

- **One app instance at a time.** A single-instance lock (a named mutex on Windows) makes a second
  launch attach to the first and quit, so the suite is serial (`workers: 1`) and each test launches
  and closes its own Electron.
- **Check before every run** that nothing is up:

  ```bash
  tasklist | grep -i electron                                # any Electron, incl. orphans
  netstat -ano | grep LISTEN | grep -E ':(5173|25413)'       # the test dev server
  ```

  "No Electron windows appeared", or a blank window failing to load `127.0.0.1:<port>`
  (`chrome-error://chromewebdata`), means a stale instance — close every Electron and rerun. The
  launch fixture retries once for a not-yet-reaped previous test, not for an instance you left up.

- **Own userData.** Tests run on `ai-playground-e2e` beside the app's userData
  (`e2eUserDataDir.ts`), with `AIPG_USER_DATA_ROOT` moving the Documents data inside it — so no dev
  setting (a disabled backend, a version override) reaches a test. Delete it for a clean slate.
- **Global teardown deletes the run's Sessions** — every install re-points all Sessions' devices,
  so a pile of old ones slows every later launch.
- **Main is rebuilt once per run** (`ensureMainBuilt`) and copied into `WebUI/dist` — a stale
  `dist/main` dies at load with no window, and only that layout resolves `WebUI/node_modules`.
- **Each launch pins English and the Hardware Mode** in the dev settings overlay — locators are
  English names, and features depend on the mode. Default is `agent-box`, `nvidia` on NVIDIA;
  override with `test.use({ productMode: 'studio' })` or `E2E_PRODUCT_MODE`.
- **The window is switched to the Classic prompt bar** — specs drive its mode buttons and flat
  picker; Modern is the product default.
- **Heavy tests skip on a small GPU** via `skipIfTooHeavy()` at describe scope — inside a test body
  the fixture has already launched. Memory comes from `nvidia-smi` or `E2E_GPU_MEMORY_GB` (set it on
  Intel shared memory); an unknown size runs the test. `skipOpenVinoOnNvidia()` works the same way.
- **Two instances need two userData folders.** `remote-kernel.spec.ts` seeds a workstation and a
  thin client in temp folders, each launched with `launchElectronApp({ userDataDir })`.

## Structure

- `fixtures.ts` launches, prepares the window (`prepareWindow`) and closes; it exposes
  `electronApp`, `window` and `app`.
- `AppDriver` (`appDriver.ts`) is the entry point: whole flows (`installAllBackends`,
  `runChatPreset`, `runComfyPreset`, …) plus page objects in `pages/` as `wizard`, `shell`, `main`,
  `settings`, `downloads` and others. Keep flows there, not inlined in specs.
- `localWebBrowser.ts` drives the LAN chat page in a new BrowserWindow of the app under test — the
  suite installs only Electron, never Playwright's Chromium.
- `appErrors.ts` records every `errors.report()` line; `reportingAppErrors` appends those to a failed
  wait — the app's toast has faded by the time an assertion gives up.

## Writing tests

- **Start every test with `await app.installAllBackends()`** — idempotent from a fresh wizard or a
  running app, verifies pinned versions, and ends on a new Session so no turns leak between tests.
- **Selectors are role + accessible name/text only** (`getByRole`, `getByText`, `getByLabel`); no
  test-ids, CSS, `#id`, xpath or ancestor walking — tests interact like a user.
- **Missing accessible name → add ARIA to the component** (`role="group"` + `aria-label`, a label on
  an icon button) — a real a11y fix, not a test hook; see `SetupWizardRow.vue`, `BackendOptions.vue`.
- **Parametric over per-element**: one row component per backend, located by name (`Enable <name>`,
  `<name> options`). Type backend params as `BackendDisplayName`, never `string`.
- **Import app code as `import type` only** — erased at runtime, so the suite pulls in no app deps
  (`backends.ts` imports one zero-dependency policy module on purpose).
- **Label sections with `test.step(...)`**, and use the page objects' timeouts
  (`SetupWizardPage.INSTALL_TIMEOUT`, `MainPage.TEXT/IMAGE/VIDEO_TIMEOUT`,
  `DownloadDialogPage.DOWNLOAD_TIMEOUT`) — the default chat model reasons for minutes.
- **Pin small models and contexts** where the assertion does not need the preset's default (game
  presets pin Qwen3.5-9B, model management the smallest catalog LLM) — cost, not coverage.
- **Assert to the depth the cost allows**: Quick Coder waits for its file, Game Agent only proves
  its turn is still running a minute in.
- **Skip, don't hang, on environment gaps**: presets absent in the mode and gated models with no
  Hugging Face access `test.skip`; where a download must work (TTS), it fails instead.

## Handling app popups

- **Optional warnings are `addLocatorHandler`s registered in `prepareWindow`**, scoped by message
  text so they never consume an unrelated warning: the high-memory / video-VRAM warning (ticks "Do
  not show again", confirms) and Linux's insecure-storage warning.
- The VRAM warning can fire on a mode switch whose last-used preset is gated — before any step you
  control — which is why it is handled globally.
- **The model-download dialog is not a handler**: `AppDriver` calls `downloads.resolve()` at every
  send point, because it blocks the turn and its outcome (`none` / `downloaded` / `blocked`) decides
  skip vs fail.
- **A handler's trigger must disappear** after it runs, or the triggering action fails; use
  `noWaitAfter: true` for anything that lingers.
- **Handlers fire only inside actions and web-first assertions** — a `.count()` poll never triggers
  one, and asserting a prompt is visible can consume it.

## Domain gotchas

- **Installing is one button**: enable each backend's toggle, then "Install & Continue". Reopening
  the wizard re-enables installed backends, so re-disable Channels every time — left on, they divert
  the wizard to their setup page.
- **On NVIDIA, OpenVINO's row is disabled**; check `wizard.isAvailable(name)`.
- **Version updates** are "Update to <version>" in a backend's gear menu, shown only when installed
  ≠ pinned.
- **The Mode buttons sit in a `role="group"` "Mode"** — the Assistant preset's card is also a button
  named "Assistant".
- **Turn completion is the Send button returning**: it is replaced by Stop/Stopping during a turn;
  `MainPage.waitUntilIdle` also waits out an in-turn model download, which hides Stop.
- **Settings are Session tabs**: `showSessionTab` / `sessionTabPanel` (`pages/uiControls.ts`), or
  `SpecificSettingsPage.open(tab)` / `close()` back to the Viewport.
- **App Settings re-opens after the wizard** and can occlude controls Playwright still calls
  visible; `shell.ensureSettingsClosed()` clears it.
- **"Close" is ambiguous** — the header's window X is also named "Close" and quits the app; scope
  closes to their dialog or panel.
- **Teardown answers the close question**: with In-flight Work the app asks before quitting, and
  `closeApp` clicks Quit; a test asserting on that dialog must answer it itself.
- **Channel config lives in `safeStorage`** and outlives the run — drive every value you assert
  (`configureLocalWeb` unchecks LAN access when not asked for it).
- **The LAN page repaints on `/new` and `/load`**, dropping bubbles — wait for reply text
  (`sendAndAwaitText`), not a bubble count. Bubble roles are in `localWebBrowser.ts`.

## Before claiming done

- `npm run typecheck` — `e2e/` is in the root `tsconfig.json`.
- `npx playwright test --config playwright-e2e.config.ts --list` — a cheap no-launch check that
  every spec loads.
- For a change that asks to be smoke-tested, the real run: `npm run e2e:fast`.
