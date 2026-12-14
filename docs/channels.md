# Channels (Telegram, Slack, LAN chat)

> Keep current: when you change behavior described here, update this file in the same commit.

A Channel lets the user reach ordinary Sessions from a chat platform: Agent Notifications of a
Reachable Session fan out to every active Channel, an Answer runs in the Harness Session that
asked, and a plain message goes to that Channel's Channel Session. Why it is shaped this way is
[ADR 0010](adr/0010-channels-reach-sessions.md) (and ADR 0011 for Trial Runs); this file is how it
works. The Python service is still named `home-agent-backend` and lives in `home-agent/`.

## Who routes what: kernel vs window

Main owns the Channels (`electron/channels/`, wired by `channelsKernel.ts`). `channelState.ts`
decides which Channels are active (title-bar switch in `preferences.json` section `channels`, each
Channel's verified/enabled/identity, credential injection into the backend) and every window
projects it from the `channels-state` kernel event. `channelHost.ts` polls each active Channel every
2 s and runs the router from `src/assets/js/store/channels/` (`answerRouter.ts`, the command table,
the per-Session queue) in main; Channel Session pointers live in section `channelSessions`.

Sessions are still reached through the window (`electron/channels/windowPort.ts` ↔
`src/lib/channelWindowPort.ts`), because sending a turn, starting an Agent Run and speech live in
Agent Mode's renderer stores. What the router reads synchronously (activity, labels, Trial Runs,
open typed questions, wording) is a mirror the window pushes; anything that changes a Session is a
`channelHost:portAsk` call answered over `channelHost:portAnswer`.

- One dispatcher in the kernel, none in windows — any number of windows (a thin client included)
  must not route a message twice.
- Nothing is polled until the window has sent its first mirror — the backend's queue is cleared on
  read, so a message read with no Sessions to route to would be lost.
- Messages read but not routed because the window went away are held and routed before the next
  read — same reason: a poll cannot be undone.
- Every port answer carries the current mirror — a send that started a turn must already read busy
  to the router.
- Main compares successive mirrors to tell the router a Session settled, lost reachability or was
  deleted — the window does not report these as events.
- A Session changed on the desktop repaints the Channel that holds it open (LAN chat only),
  debounced 500 ms and held while a reply is still in flight — a turn's writes arrive as a burst.
- The queue is per Session across Channels, capped at 10 (`CHANNEL_QUEUE_LIMIT`), memory only, and
  projected to the desktop as `channel-queues` (`store/queuedChannelMessages.ts`) — ADR 0002: the
  app must not start queued work by itself at launch.
- The close question reads the queue from main (`queuedWork()`) — queued messages are In-flight
  Work.
- The window keeps download consent (`downloadConsent.ts`, `channelQuestions.ts`) and voice
  (`remoteSpeech.ts`) for a Channel turn — only the window has the dialog and the speech engine.
- On the remote kernel, setup and the switch (`channel:*` config rows, `channelHost:*` state rows)
  are `remote` — the workstation's bots are the only ones; a client configures them.

## Adapters and the Python side

Each platform is one `ChannelAdapter` (`src/assets/js/store/channels/<kind>Adapter.ts`) plus one
Python module (`home-agent/channels/`), joined by `ChannelKind` in both languages. The Python
`CHANNELS` registry drives the generic Flask routes `/channel/<kind>/{config,identity,poll,flush,
send/<action>}` in `home-agent/web_api.py`. Adapters send through `channelTransport.ts`: main
installs a transport straight to the backend, the window keeps the IPC bridge.

- Adding a platform touches no shared logic — one adapter, one module, one registry entry.
- Credentials are safeStorage blobs written by main (`homeAgentBackendService.ts`); config outlives
  an app window — e2e tests must drive a setting to the value they want, not assume it.
- Streaming replies are the Notifier's (`electron/agent/replyDrafts.ts`): one edit budget per
  Channel, shared by its open drafts — Telegram allows ~1 edit/s per chat, Slack ~50/min.
- Telegram drafts get a 20 s keepalive — Telegram drops a draft it has not heard about for 30 s.

## Outbound action allow-list

Actions are named after adapter methods, so they cross the language boundary in camelCase
(`editMessage`) and `home-agent/channels/actions.py` maps them to `send_*` methods
(`send_edit_message`). `SEND_ACTIONS` there is the allow-list the send route dispatches against.

- The TypeScript union lives in the `channel:send` manifest row (`src/types/ipcChannels.ts`) and is
  repeated in `preload.ts` and `homeAgentBackendService.channelSend` (both compile-checked);
  `SEND_ACTIONS` must be updated by hand to match — nothing crosses the language boundary.
- Dispatch is against a known set, never by probing attribute names — the action becomes a method
  name.
- Unknown action → 404; a known action a channel does not implement → a distinct 404 — a channel
  may omit what it has no use for (only LAN chat has `history`), and the log says which.

## Slash commands checklist

A command (`/help`, `/sessions`, `/load <n>`, `/new`, `/agents [name]`, `/agentsin`, `/stop`) is
wired only when it is in **all five** places — each platform forwards only commands it was told
about, so a missing one is silently dropped (Telegram) or rejected (Slack):

1. **Router** — a `ChannelCommand` in `channelCommands.ts` / `channelSessions.ts` /
   `channelAgents.ts` / `answerRouter.ts`; its `usage` + `describe` are its `/help` line. A button
   it sends needs a `ChannelCallback` prefix.
2. **Help wording** — a `help*` field in `AnswerRouterCopy` (`src/lib/answerRouterWording.ts`)
   mapped to a `CHANNEL_HELP_*` key in `en-US.json` and all 12 other locales.
3. **Transports** — `home-agent/channels/commands.py`: a `ChannelCommand` in `CHANNEL_COMMANDS`
   (drives Telegram handlers + menu and Slack handlers) and any button prefix in
   `COMMAND_CALLBACKS`.
4. **Slack manifest** — `slash_commands` in `MANIFEST_JSON`, `src/components/SlackSetupSteps.vue`.
5. **LAN chat menu** — the `COMMANDS` array in `home-agent/channels/local_web_app_html.py`.

- One `CHANNEL_COMMANDS` feeds both Telegram and Slack — they can never diverge from each other.
- A `COMMAND_CALLBACKS` value names the command a tap stands for (`runAgent:` → `/agents <id>`);
  `None` forwards the tap as a callback — a tap whose prefix is missing never reaches the router.
- Commands are lowercase; other spellings go in `queued` / `telegram_aliases` (`/start` → `/help`)
  — Slack and Telegram's menu require lowercase.
- LAN chat reaches the router without `commands.py`, so a command working there proves nothing
  about Telegram/Slack.

## LAN chat page (`local-web`)

`home-agent/channels/local_web.py` is the server itself: a `ThreadingHTTPServer` in a daemon thread
serving one self-contained page (`local_web_app_html.py`) on loopback, or all interfaces when
`allowLan` is on. Inbound is `POST /api/chat` behind a password login; every `send_*` is pushed as
one Server-Sent Event on `GET /api/events`.

- The page is a raw HTML/CSS/JS string — no build, no types, no lint: verify in a browser and run
  `node --check` on the extracted `<script>`.
- Only `formatBotText` output may reach `innerHTML`; base64, mime types and filenames are set as DOM
  properties, audio mimes are allow-listed — the page renders other people's data.
- It keeps no history, so an event sent with no browser connected is gone, and `/new` and `/load`
  repaint it (`ChannelAdapter.replayHistory`, implemented only here).
- SSE cannot edit, so a settled prompt is its own `editMessage` event and the page retires its
  buttons; typing carries `state: start|stop`.
- Every `update` carries a `draftId` and the page keeps one bubble per open draft; the settling
  message carries the same id — several replies can stream at once.
- Restarts run under `_start_lock` and wait for the old socket to close before rebinding — the
  port is the same.
- Login is constant-time (`compare_digest`) and rate-limited per source address, sessions are
  capped at 64, bodies at 64 MB — with `allowLan` it is reachable by other people.
- Any response sent before its request body is read closes the connection — otherwise the
  keep-alive stream desyncs.
- Keep the `# nosec B104` and its justification on the `0.0.0.0` bind — that bind is what
  `allowLan` means, and Bandit scans the whole repo in CI.
- Bubbles have roles and names (`Your message`, `AI Playground response`/`draft`/`prompt`,
  `Agent message`, `Choose an option`) — e2e tests select by them, not by CSS.

## Verifying by hand

Use LAN chat: no Telegram/Slack credentials, just a password and a browser tab on loopback, through
the same poll → `channelHost` → router path every Channel takes. Set it up from the gear next to the
title-bar Channels toggle, open the printed URL and log in.

- `/help`, `/sessions`, `/load` and `/new` need no model; a plain message or an Answer runs a turn
  in its Session and needs that Session's model (and ComfyUI for media).
- Mark a Session Reachable first — only Reachable Sessions reach a Channel.

## Tests

- `WebUI/electron/test/channels/` — router, host, window port, state, adapters, queue questions.
- `WebUI/electron/test/adapters/backends/localWebConfig.test.ts` — LAN chat config.
- `python -m unittest discover -s home-agent/tests` — commands, action mapping (every
  `SEND_ACTIONS` entry resolves on the LAN channel), the three channel modules.
- `WebUI/e2e/channels-local-web.spec.ts` with `e2e/localWebBrowser.ts` — the served page in a real
  BrowserWindow, so a break in its own JS is caught.
