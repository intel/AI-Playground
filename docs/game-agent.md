# Game Agent, Quick Coder and the game library

> Keep current: when you change behavior described here, update this file in the same commit.

Game Agent and Quick Coder are agent presets (`agentPreset: true`, `agentWorkspace: 'games'`) that
build browser games into a shared game library. Game Agent grows a scaffold over many steps with
art and play-testing (`game-studio` capability, which pulls in `media` and `web-debug`); Quick
Coder writes the whole game in one file in one turn (`game-studio-quick`). Both run on the Pi
harness; the generic folder-based agent is described in [agent-preset.md](agent-preset.md).

## Library and folders

`electron/agent/games/gameLibrary.ts`. The first turn of a game mints `<games>/<slug>/`
(`getGamesDir()`, under the user-data root) with a `game.json` card; `listGames()` scans the
library root's immediate children for cards.

- No central index — a folder the user copies in shows up and a deleted one is simply gone.
- The folder name is the game's id and never changes — it is the workspace, sandbox root, preview
  server root and Pi session key; the display name lives in `game.json`.
- Provenance (`backend`, `startingModel`, `initialPrompt`) is written once and is not patchable.
- The app window loads game images through `aipg-media://games/...` — it cannot load `file://`, so
  the scheme serves the library as a second root (`aipgMediaRoots` in `electron/main.ts`).

## Scaffold

`gameScaffold.ts`: `createGame()` writes `index.html` (canvas + classic `<script src="game.js">`)
and `game.js` — a running dt loop, keyboard/pointer input, `window.__game`, split by
`// === section ===` markers.

- The first agent action is an `edit`, not a whole-game `write` — a full write competes with the
  output-token cap.
- Two files with section markers — `edit` matches unique text, and short marked blocks are
  unambiguous targets.
- `game.js` is a classic script, never `type="module"` — Play opens the game as `file://`, where
  modules and sibling `fetch()` are blocked; it would only work in the HTTP preview.
- `writeScaffold` never overwrites an existing `index.html` — that folder holds someone's work.

## Play-testing probe

`electron/agent/previewProbe.ts`; served by the workspace preview server in
`piWorkspaceRuntime.ts`. Every HTML response gets `/__aipg-probe.js` injected;
`browser {"action":"probe"}` returns errors, frame count, canvas ink ratio, input listeners, the
effect of a synthesized keypress and `window.__game`, ending in one verdict.

- Text, not vision — a screenshot costs an image decode per check and asks a mid-size model to
  judge a picture; the skill tells the agent not to read screenshots back.
- Injected by the server, not written to the game — an edit cannot break it, it runs before the
  game's code, and the shipped file stays what the model wrote.
- The probe path is answered before the containment check — a workspace file cannot shadow it.
- HTML is buffered, not streamed — the injection changes `Content-Length`.

## Library card and the Arcade

The agent fills the card with the `game` tool (`set_metadata`, `set_icon`), following the
`html-game-studio` skill. The game bar (`GameBar.vue`) offers Play, the folder, and — Acer only —
Add to / Update in Arcade (`publishGame` sets `published`) plus opening the arcade.
`writeArcade` regenerates `games/index.html` + `games/library.json`.

- The skill asks for `set_metadata` first — runs that end early still leave a named game.
- The arcade is Acer-only (`oemBranding.showsArcade`) — it is an Acer deliverable; elsewhere a game
  is just its folder.
- Wording comes from `oemBranding` (`arcadeLabel`, `arcadeTarget`, `presetLabel`), never a
  hardcoded "Acer".
- The manifest is inlined into the gallery — a `file://` page cannot fetch a sibling JSON, and it
  must work with the app closed.
- Arcade membership is recorded in the library (`published`, `setArcadeShown`), not by editing the
  page — the page is regenerated on every open.

### Shipped samples

`arcadeSamples.ts` copies `WebUI/external/arcade-samples` (an `extraResources` entry, ordered by
`samples.json`) into `<games>/_arcade-samples/` on every Acer arcade write.

- Nested one level down — `listGames()` cannot see them, so a sample never appears as a session
  or becomes a workspace.
- Kept out of `library.json` — that file is the upload input for the user's own games.
- Hidden samples are listed in the library root, not as `published: false` — every write recopies
  the bundle over the samples, and the list survives a reinstall.

## Attachments and vision

A game's attachments are copied to `<game>/attachments/` and referenced as `@attachments/<file>`
(`workspaceAttachments.ts`). For a vision model the referenced images also ride the prompt as image
parts (`turnAttachments`), and Pi's `read` returns an image as an image part.

- The sandbox read operations supply `detectImageMimeType` (`piToolOperations.ts`) — without it
  image bytes are decoded as UTF-8 text.
- The model is registered with `input: ['text','image']` when `supportsVision` is set
  (`modelInput` in `piModelRuntime.ts`) — otherwise Pi drops the image.

## Sessions and presets

A Harness Session records the preset it was held with (`AgentSessionRecord.presetName`).
`sessionListedUnderPreset` (`agentModeSessions.ts`) lists Game Agent and Quick Coder sessions
together; resuming one switches back to its own preset. Older records are migrated by folder
(`migrateSessionPresets`).

- Changing agent preset by hand always starts a blank session — capabilities are frozen on the
  record while instructions are read live, so a carried session would mix two presets.
- The watcher hangs off `agentPresetName`, which follows agent presets only — a non-agent preset
  becoming active mid-turn changes nothing.
- Anything derived from "the active preset" during a turn reads `agentMode.activeAgentPreset` — it
  remembers the agent preset, so a click elsewhere mid-turn cannot swap capabilities or abort.
- Media runs do not move the active preset — the artifact runner resolves its workflow without
  switching.

## Planning-only thinking

`electron/agent/planningPhase.ts`. When `agentMode.planningThinkingOnly` is on, thinking is
switched off once the capability's `planningEnd` is reached: `plan-file` (Game Agent writes
`design.md`, then works its checklist) or `first-write` (Quick Coder's first write is the game).

- The plan lives in a file, not a trace — a trace cannot carry a plan between steps, so the model
  would re-derive it at every tool call.
- Only ever off, never on — the switch is the user's; this may end thinking early, not start it.

## Quick Coder and the plan handoff

`game-studio-quick` owns the session (`ownSession: { baseTools: ['write'], writableFiles:
['index.html'] }`): the preset's instructions replace Pi's prompt, orientation and skills index,
and the tools are `write`, `game` and `offer_game_agent`. Its folder is minted with
`createGame({ scaffold: false })`.

- `writableFiles` refuses any second file — a model that also writes `game.js` leaves code the
  page never loads; the refusal is a correction it can act on in the same turn.
- `ownSession` capabilities are excluded from the Agent Settings list (`listCapabilities`) —
  enabled beside another agent they would replace its prompt and tools.
- `planHandoff` splits the first turn: the model is asked for the plan only, then `handOffToBuild`
  (`piTurnRunner.ts`) sends the approval as a second `session.prompt()` in the same turn — else
  plan and game arrive in one breath and switching thinking off saves nothing.
- No handoff when the plan step already wrote a file — the game would be written twice.
- Only a session that starts empty plans (`planPending`) — a resumed one holds a finished game.
- The split always happens; the setting only decides whether the build drops thinking.

## Handoff to Game Agent

Quick Coder cannot read what it wrote, so a bug report or change is answered with
`offer_game_agent` (`reason` shown to the user, `summary` for the next agent). It is a store tool
(`storeTools` on `createAgentTurnRuntimes`) that shows a confirmation card; acceptance records a
pending handoff, and `startGameAgentHandoff` runs once the offering turn has ended.

- The switch waits for the turn to end — `generate()` inside the tool would nest a turn, and
  switching mid-turn would file the one-shot run under Game Agent.
- It starts a new session on the same folder, not the old one re-tagged — the Quick Coder
  transcript was written under instructions that are wrong for Game Agent.
- The first Game Agent turn is sent automatically (`gameAgentHandoffPrompt`): the summary (or the
  card), the user's request, and that the game is one `index.html` with no `game.js`.
- `movingSession` is held across the `switchPreset` — otherwise the preset watcher blanks the
  folder being handed over.
- Game Agent's prompt treats a folder without `game.js` as a finished single-file game to change,
  not a scaffold to grow.

## Parallel media calls

Models request a whole spritesheet at once, and both Pi and the AI SDK dispatch tool calls in
parallel. All media work queues main-side on the orchestrator (`electron/kernel/orchestrator.ts`):
one FIFO for artifact runs and one lane that runs whole `media` requests one at a time.

- Tool submissions park FIFO on the artifact queue, while panel runs wait in the Turn Queue — a
  parallel tool batch must all run, one at a time, in call order.
- With Keep Models Loaded off, the GPU goes back to chat only once the artifact queue drains
  (`drainQueue`) — a spritesheet costs one model swap, not one per sprite.

## Smoke-testing by hand

- Ask Game Agent for a trivial game and name the `Dummy Image (test)` workflow for the cover
  (dev mode or `showDebugSettingsInUI`), then Play; a 9B model may need one "finish the library
  card" follow-up to exercise the `game` tool.
- Check Acer branding with Settings → Developer → **OEM vendor override** (needs
  `showDebugSettingsInUI`) and restart: presets read "Acer Game Agent" / "Acer Quick Coder" and
  the arcade buttons appear. It writes `oemVendorOverride` in settings.json; real detection
  (`oemDetection.ts`) is Windows-only.
