# Errors, Generation State, Activities & Permissions

> Keep current: when you change behavior described here, update this file in the same commit.

One typed model and one sink per concern; producers report in, the UI reads. Paths are under
`WebUI/`.

## Error model

`AppError` (`src/assets/js/errors/types.ts`): `code`, `category`, `severity`
(`info | warning | error | fatal`), `surface` (`toast | inline | modal | silent`), `userMessage`,
`technicalMessage`, `context`, `recoverable`, `action?`, `cause?`, `timestamp`. Helpers in
`src/assets/js/errors/appError.ts`: `createAppError`, `isAppError`, `toAppError` (coerce any caught
value), `extractMessage`, `serializeAppError` / `deserializeAppError`, and the cancellation trio
`createCancellation` / `isCancellation` / `rethrowCancellationAs`.

- Branded with a plain `__isAppError: true` literal, which `isAppError` checks; across IPC it
  travels as the unbranded `SerializedAppError` and is rebuilt by `deserializeAppError`.
- `toAppError` returns an `AppError` it is handed as is (a copy only when `defaults` carry `context`) — a typed error
  from deep down keeps its code and message, and its identity drives de-duplication.
- Every new well-defined failure gets a stable `code` (`<area>/<what>`) and a short actionable
  `userMessage`; detail goes in `technicalMessage` — the user sees one string, logs see the rest.
- A user's cancel is `createCancellation()` (`user/cancelled`, `info`, `silent`; logged at debug,
  test with `isCancellation`) — declining a download is not a failure, so it must never toast.

## Error sink

`useErrors().report(value, defaults?)` (`src/assets/js/store/errors.ts`) is the only place the
renderer surfaces errors: normalize via `toAppError` → skip if already handled → record in
`recentErrors` / `lastError` → log → surface. It returns the `AppError`, so `throw errors.report(e)`
both surfaces and propagates.

- Never call `toast.error` or rely on bare `console.error` for an error path — one policy keeps the
  same failure looking the same everywhere.
- De-duplication is by instance (`WeakSet<AppError>`) — a reported-then-rethrown error caught again
  higher up, or resurfacing as an unhandled rejection, is not shown twice.
- `surface`: `toast` shows it; `inline` and `silent` show nothing (the caller renders it, or it is
  background work such as Channel traffic); `modal` falls back to toast. Default is `toast`.
- Global capture in `src/main.ts` (Vue `app.config.errorHandler`, `unhandledrejection`,
  `window` `error`) feeds the sink — nothing falls through silently.
- Main-process failures cross the kernel stream as `error` events (`emitFailure` / `emitError` in
  `electron/kernel/kernelBus.ts`), projected into the sink by `src/lib/kernelLedgerProjection.ts` —
  main has no toast of its own.

## IPC and Python failure shapes

- An IPC handler returns what its manifest row declares: raw data, or an envelope `IpcOk | IpcFail`
  (`IpcMutationResult`, `IpcDataResult<T>`, `IpcOkWith<...>` in `src/types/ipcChannels.ts`) — a
  failure is a value the renderer must handle, not a rejected promise it may forget.
- Main builds the failure arm with `ipcFail(e)` / `ipcErrorText(e)` (`electron/kernel/typedIpc.ts`);
  the renderer turns `success: false` into an `AppError` through the sink.
- Python backends answer `{"code": 0, "data": ...}` on success and `{"code": -1, "message": ...}` on
  error.

## App boot state machine

`globalSetup.loadingState`: `verifyBackend → setupWizard → loading → running | failed`. `App.vue`
renders the screen for the current state.

- `setupWizard.initialize()` catches any init failure, sets `failed` + `globalSetup.errorMessage`
  and reports `setup/initialize-failed` as `fatal`, `silent` — the failed screen already shows it.

## Generation lifecycle (image / video / 3D)

The engine runs in main (`electron/artifact/runner.ts`); the renderer stores are projections of its
kernel events. One run is active at a time.

**Renderer request** — `runArtifact(request, ctx)` (`src/assets/js/artifact/runArtifact.ts`): one
resolved `ArtifactRequest` in, one settled `ArtifactResult` (`completed | failed | cancelled` +
done items) out. It resolves preset and variant via `presets.resolvePresetVariant`, snapshots saved
inputs, injects the source image, registers queued `MediaItem`s, then submits over `artifact:run`.

- Resolution never switches preset, variant or prompt fields — a tool or Channel generating media
  must not move the user's UI.
- A failure with nothing started drops its queued stubs, and an IPC failure settles the items
  locally — no permanent placeholders.

**Main runner** — readiness (backend start, custom-node / pip installs), workflow rewrite, ComfyUI
submission, the websocket, per-item seeds, cancellation; streams `artifact-phase` / `artifact-item`
/ `artifact-done` on the kernel bus.

- Missing models are asked at submit (`prepareRunModels`), with a fallback ask inside the run — a run
  waiting on the user must not hold the queue or the GPU.
- Model check and download consent stay renderer-side, reached over `artifact:request` /
  `artifact:respond` (`src/assets/js/artifact/mediaRequestBridge.ts`) — the models store, HF token
  and download dialog live there.
- `summarizeComfyExecutionError` (`src/assets/js/store/comfyUiMessages.ts`) turns ComfyUI's `execution_error`
  into a short `userMessage` (size mismatch, OOM, missing file…) — raw tracebacks are not for users.

**Watchdog** — the runner is the single stall owner: one re-arming 5-minute idle timer over every
phase (boot, installs, model load, execution, settlement).

- Any phase change, recognised websocket message or preview frame re-arms it — silence, not total
  duration, is the stall signal.
- On expiry it first asks ComfyUI's `/queue` whether it still holds this run's client id — a video
  model's load plus first step can be silent for longer than 5 minutes.
- The bridge pings `{ progress: true }` every 30 s while a consent dialog or download is open — a
  human deciding is not a dead pipeline.

**Crash detection** — once the backend is running the runner watches its status; leaving `running`
mid-run fails the run.

- The status watch subscribes before `start()` — a fast start that reaches `running` with no status
  event cannot hang the run.
- Requirement installs stop/start ComfyUI before the crash watch is armed — an intentional restart
  must not read as a crash.

**Projection** — `imageGenerationPresets` maps phases 1:1 onto `GenerateState`
(`no_start → start_backend → install_workflow_components → load_workflow_components → load_model →
generating → image_out`, plus `error`; type in `src/types/mediaItem.ts`) and `MediaItem.state`
(`queued | generating | done | stopped | failed`). `failGeneration` / `cancelGeneration` settle every
in-flight item.

- Only panel-owned runs (`owner.kind === 'panel'`, or run ids it tracked itself) drive the Image Gen
  overlay; tool-owned runs render on their own card via the `artifactRuns` store
  (`ArtifactCard.vue` / `ChatWorkflowResult.vue`) — two runs must not fight over one overlay.

## Orchestrator: admission and the GPU window

`electron/kernel/orchestrator.ts` is the one queue and GPU policy for everything that competes for
the GPU. `submitArtifactRun(payload, { queue })`:

- `'turn'` (panel runs) joins the Turn Queue with agent and local chat turns, waiting FIFO for the
  one exclusive place — panel runs queue behind a busy turn instead of failing.
- `'queue'` (chat tools, in-process agent tools, the media specialist) parks FIFO on the artifact
  queue and may run nested in its parent turn — a turn's own media must never wait behind that turn.
- A whole `media` request takes the media-request lane (`runMediaRequest`) — parallel tool calls from
  one model step run one at a time in call order.
- A member waiting on the user (`beginUserWait`) gives up its place and reclaims it at the front
  when it next needs the model — a pending question must not block everyone else.

**GPU window** (`withGpuWindow`): before a run the chat backend is stopped (after open chat HTTP has
drained); after it ComfyUI is freed and the chat backend restarted.

- A run that still sees media queued behind it skips the swap back — a spritesheet costs one swap,
  not one per sprite; the last run out does the cleanup.
- `keepModelsLoaded` skips the swap onto media but never the swap back — a keep-true tail after a
  real swap still returns the GPU to chat.
- The window flips to `media` before the stop — a turn passing the gate mid-stop would die with its
  backend.
- Swap-back failures are logged, never thrown — a cleanup error must not replace a finished result.

## Activity / progress sink

"What is the app busy with right now." `Activity` (`src/assets/js/activities/types.ts`): `id`,
`category` (`backend | inference | rag | tools | browsing | generation | setup | unknown`), `label`,
`detail?`, `progress?` (0..1, absent = indeterminate), `scope`
(`global | chat(conversationKey) | imageGen`), `state`, `parentId?`. Sink:
`useActivities()` (`src/assets/js/store/activities.ts`) with `begin` / `update` / `end` / `track`,
`chatActivity(key, exclude?)`, `imageGenActivity`, `endScope(pred, state)`.

- `track(input, fn)` ends the activity on success or throw — an activity can never get stuck.
- `chatActivity` returns the innermost active activity scoped to the chat or nested under one via
  `parentId` — a generation started by a tool surfaces on that chat turn.
- The store has no store dependencies — it avoids import cycles; reconciliation (`endScope`) lives in
  the producers that know when a turn ends.
- Main-side tools report through `trackChatToolActivity` (`electron/chat/chatToolActivity.ts`) →
  kernel `activity` events → `kernelLedgerProjection` — one sink regardless of process.
- The generation FSM is bridged to one `generation` activity by `comfyUiPresets`, nested under
  `generationParentActivityId` — the chat line shows generation progress without a second model.
- The chat store's `processing` watch calls `endScope` on chat `inference`/`tools` activities when a
  turn ends — stop or stream errors can skip `onFinish`.
- Consumers exclude `generation` (`ChatActivityIndicator.vue`, `SessionTimeline.vue`) — the inline
  artifact card already draws it; the parent "Generating image…" line stays.
- New labels go in `en-US.json` as `COM_ACTIVITY_*` (and every locale, per the i18n rule).

### A chat turn, end to end

```mermaid
flowchart TD
  submit["User submits prompt"] --> consent["checkModelAvailability()"]
  consent -->|"begin"| backend["activity: backend prep (backend)"]
  consent --> extras["buildTurnExtras()"]
  extras -->|"track"| tools["activity: Preparing tools (tools)"]
  consent -->|"begin if rag"| ragAct["activity: Searching documents (rag)"]
  extras --> send["chat:submitTurn"]
  send --> engine["turnEngine (main): GPU admit, then RAG"]
  engine -->|"chat-rag ends rag activity"| stream["streamText in main"]
  stream -->|"begin on start chunk"| think["activity: Processing prompt (inference)"]
  think -->|"first token / tool call clears"| respond["model streams response"]
  respond -->|"tool call"| toolexec["tool body in main"]
  toolexec -->|"kernel activity event"| toolAct["activity: Running tool / Generating image (tools)"]
  toolAct -->|"parentId"| genAct["activity: generation phases (generation)"]
  toolexec -->|"tool result re-arms as 'Processing results'"| think
  respond --> done["turn ends: activity cleared; endScope safety net"]
```

## Permissions (consent)

Every consent prompt an inference or download path needs goes through one seam. Policy lives in main
(`electron/permissions/permissionsService.ts`): grant lookup, skip-confirmation, pausing the turn
that asked. The renderer is the dialog / channel adapter (`src/assets/js/permissions/permissionsAdapter.ts`,
reached over `electron/permissions/promptAdapter.ts`). Renderer callers use the verbs in
`src/assets/js/permissions/permissions.ts`:

- `requestDownload(models, { conversationKey? })` / `requestDownloadConsent` (decline → `false`) —
  the desktop download modal, or an in-channel question while a Channel turn is active (mirrored on
  the desktop).
- `requestVramWarning({ presetName, message })` — the high-memory / video-VRAM preset warning; a
  confirmed "do not show again" records a `remember` grant `vram-warning:<presetName>`.
- `notify(message, onConfirm?)` — one-way guidance (install-needed notices); renderer-local, no grant.

Decisions:

- No inference or download code instantiates the dialog store — one seam keeps consent policy
  checkable and lets it live in main.
- No silent auto-allow: a grant exists only because the user ticked "do not show again" or pre-filled
  it in Settings → Permissions.
- The `download:remote-turns` pre-grant skips only the in-channel question on a Channel turn — never
  the desktop modal; gated models still decline and progress still streams.
- A decline crosses back as `cancelled` and becomes `createCancellation()` — a stopped turn must not
  report "could not start generation".
- A prompt names the turn it holds up; that turn yields its Turn Queue place while the user decides.
- A paused Agent Session's prompt waits until that session is on screen (`sessionPromptPort.ts`) —
  prompts must not pop over unrelated work.
- Permissions never imports the Channels store; Channels registers `remoteTurnPort.ts` — keeps the
  consent path free of the renderer graph.
- Grants live in main's one-writer file (`electron/persist/grantsStore.ts`); `permissionGrants` is
  its projection for Settings → Permissions, migrating legacy `memoryAlertSuppress_*` flags once.

Parked follow-ups for these areas: [`docs/architecture-target.md` §8.2](architecture-target.md).
