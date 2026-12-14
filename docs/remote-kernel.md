# Remote kernel (thin client ↔ workstation)

> Keep current: when you change behavior described here, update this file in the same commit.

One AI Playground (the thin client) can render another's kernel (the workstation) over the LAN:
its kernel-state IPC rows are forwarded to the workstation and the workstation's kernel event stream
is relayed back. A preview, visible on every install since ADR 0024; the code lives in
`WebUI/electron/kernel/remoteKernel/`.

## Modes and settings files

Settings → App → **Remote inference** picks `off` / `host` / `client` (`remoteKernelMode`,
`remoteKernelHostPort` default 47800, in `settings.json`), applied on restart. Secrets live in
userData files via `persist/remoteKernelSecrets.ts`: `remote-kernel-tls.json` and
`remote-kernel-devices.json` (workstation), `remote-kernel-paired-host.json` (client).

- Not developer-gated (ADR 0024): a packaged build honours a saved `remoteKernelMode`; only demo
  mode hides the section.
- Secret files are safeStorage-encrypted when available (owner-only plaintext otherwise) and
  replaced whole via temp file + rename — a crash never leaves half a device list.
- Only a missing file reads as empty; an undecryptable one throws — a locked keyring must not mint
  a new certificate and forget every device. Host mode then refuses to start and says why;
  **Reset pairing** is the deliberate way out.

## Routing table

`src/types/ipcRouting.ts` classifies every manifest row: invoke/send rows `local` or `remote`, push
rows `local` / `broadcast` / `driver`. `typedHandle`/`typedOn` (`kernel/typedIpc.ts`) record every
handler for remote dispatch (`dispatch.ts`) and, in client mode, register forwarders for `remote`
rows; `typedSend` goes through `kernel/rendererSinks.ts`.

- Each table `satisfies Record<…>` — a new manifest row fails the build until it is classified.
- The host dispatches `remote` rows only (403 otherwise) — a peer must not reach window chrome or
  native dialogs.
- Handlers that read the caller's window off `event.sender` stay `local` — a remote call gets a
  synthetic event whose `sender` is the workstation window.
- That event carries `remotePeerId` (`remoteCallerOf`): `getLocalSettings` drops the demo passcode
  for it, and `updateLocalSettings` lets it change only the allow-list in `remoteSettings.ts`.
- `driver` pushes make a renderer execute work, so each goes only to the renderer that started its
  turn or run — a tool must never run twice.
- Ownership is keyed by ids (`DRIVER_WORK_KEYS` on the call, `PUSH_WORK_KEYS` on the push), not by
  "who called last" — queued media runs resume in another run's context.
- A disconnected peer's driver pushes are held 30 s for its reconnect, then go to the window; a
  revoked device's work goes to the window at once.
- Prompts (`permissions:prompt`) broadcast and the first answer wins.

## Pairing

`pairing.ts` + `spake2.ts` (RFC 9382, P-256, tested against the RFC vectors): the workstation
opens a two-minute window with a 4-digit code; the client types it and both run SPAKE2.

- The code never crosses the wire; it is hashed with the certificate fingerprint the client sees,
  also bound into the transcript — a device in the middle fails key confirmation.
- Every started session spends one of five attempts — the host's confirmation already reveals
  whether a guess was right.
- Success seals a per-device token under the SPAKE2 key; the host keeps only its hash.
- Revoke cuts every connection the device holds at once (stream, RPCs, tunnel, media).
- Failed auth is rate-limited per address (10 per minute); repeats of one stale token count once —
  a client fires its whole boot in parallel and must not lock itself out of re-pairing.

## TLS

`tlsIdentity.ts`: the workstation serves HTTPS with a self-signed P-256 certificate; the client
pins exactly that certificate (`pinnedTls` in `client.ts`).

- Trust is `ca` + a fingerprint `checkServerIdentity`; the hostname is not checked — the LAN IP can
  change, the pin is what identifies the workstation.
- The certificate is marked `CA:TRUE` — Electron's BoringSSL refuses a pinned self-signed root
  without it while Node's OpenSSL accepts either, so Vitest cannot catch the regression; the store
  test asserts the flag. A stored certificate without it is regenerated.

## Discovery

`adapters/lanDiscovery.ts`: a workstation advertises `_aipg-kernel._tcp` (name, fingerprint hint,
pairing open); the client's "Search the network" browses for 3 s. Trust comes only from pairing.

- The record is re-published when a pairing window opens or closes, one advertise/stop at a time —
  overlapping calls would leave a second or stale record.
- Manual address entry stays — multicast is blocked on many networks and does not cross subnets.

## Transport and liveness

`host.ts` / `client.ts`: HTTPS on the host port, bound to all interfaces, under `/aipg/remote/v1`,
with the device token in `x-aipg-remote-token`. Routes: `/rpc` (JSON via `wireCodec.ts`), `/events`
(SSE: kernel events, pushes, `hello`, `resync`), `/media` (the client's `aipg-media` handler, with
ranges) and `/svc/<port>` (the renderer's direct backend fetches).

- `wireCodec` keeps byte arrays and `undefined` — IPC structured clone does, and a `null` in place
  of an omitted argument defeats a handler's default parameter.
- The client rewrites loopback service URLs onto a local tunnel that adds the device token, so the
  tunnel answers only under a per-boot secret and a loopback Host — nothing local can borrow it.
- The host proxies only ports its service registry runs (`servesPort`) — never another listener.
- A dead link is noticed by silence: the host pings every 15 s, and 40 s without a byte on
  `/events` counts as lost — a Wi-Fi drop or a sleeping workstation sends no FIN.
- `hello` carries the bus seq and a `bootId`; every reconnect after the first sends `since` (`0`
  included), so a gap is replayed or answered with `resync` (a window reload), never skipped.
- An RPC fails after 60 s of silence, not 60 s in total: a handler still running after one heartbeat
  answers `200` early and pads with whitespace — installs and user prompts never time out, with no
  per-row exemption list.
- RPCs share a pooled pinned keep-alive agent (idle 20 s, under the host's 30 s keep-alive) — a
  socket is never reused as the host closes it.
- Tool images make events megabytes each, so the host bounds what it holds: a peer whose unsent
  backlog passes 8 MB is cut and comes back with `since`.
- The replay buffer is capped at 32 MB and 5000 events, and kept only while a peer is connected or
  for 10 minutes after the last left — with nobody to replay to, a returning client resyncs.

## Following turns across windows

A thin client's kernel bus only relays (`setKernelRelayOnly`) — its own events would interleave a
second `seq` the projection cannot order. Agent turns are followed live in every window with the
Harness Session (`observe` in `store/agentModeTurn.ts`).

- The sending window passes its user message id; main puts it, the prompt and any `rewindTurnId` on
  the turn's first event (`origin`), and names the reply `<turnId>-reply` — both build one message.
- A follower that already has the message is watching a regenerate or edit: it drops what followed,
  shows the current text, and forgets the dropped answers from its timeline.
- Only the sending window saves the record; others re-read it on its `stored` event
  (`refreshStoredSession`) — or their next save would drop the turns they only watched.
- A window joining mid-turn learns `startedElsewhere` from the snapshot (driver owner in
  `rendererSinks.ts`) and follows instead of adopting; a reloaded sender, or one whose sender is
  gone, adopts and saves.

## Channels and Schedules run on the workstation only

- The workstation's kernel polls and routes Channels; the `channel:*` config rows, `channelHost:*`
  state rows and `safeStorage:*` are `remote`, so Channel setup on a client configures the
  workstation's bots.
- A thin client (`isThinClient`, `src/lib/thinClient.ts`) starts no schedule ticker, skips no missed
  slots and leaves run markers without a turn alone — the tasks file is the workstation's, and a run
  waiting for a busy Session has a marker but no turn yet.
- Open issue: each renderer saves whole tasks from its own copy, so one side's edit can be
  overwritten by the other's next save — fixed by Agent Runs in the kernel
  ([architecture-target §8.4](architecture-target.md#84-planned-postponed-stored-settings-turns-and-agent-runs-in-the-kernel)).

## Device or workstation

Kernel state (Sessions, media, models, presets, backends, GPU metrics, Channels, secrets) is the
workstation's; the screen, mouse, local disk and look-and-feel are the device's. Decide it per row.

- Client overrides (`thinClientOverrides.ts`, `setClientOverrides`) let a thin client handle a row
  itself; add one when a remote row would open, reveal or play something, or send a client path.
- Open, reveal, drag and save act on a local copy fetched over the link (`mediaCopies.ts`, refetched
  on every use, since the file may change).
- Games and the arcade open in a sandboxed window whose session serves only `aipg-media://games`.
- What cannot work (opening a workstation folder, picking one via `pickWorkstationFolder`) is
  refused, and the UI disables the control with a tooltip (`WorkstationOnly.vue`) or leaves it out.
- Send bytes, never a client path: a picked RAG document is uploaded (`ragDocuments:upload`) and
  indexed by the workstation path it answers; attachments travel as bytes.
- `DEVICE_PREFERENCE_SECTIONS` live in each device's own preferences file; the workstation refuses
  a peer's write of them. A new section is workstation-scoped unless it only describes this device
  (Cloud Mode providers are workstation sections: their keys live there).

## Startup

`startClient` runs before `initEventHandle` — its remote rows must become forwarders when the
registries register, or the renderer could call rows before they are bound.

- The startup probe is short (two tries, ~6 s) because the window waits on it; on failure the client
  runs locally (Settings stays usable) while `retryInBackground` probes (5 s doubling to 60 s).
- Once the workstation answers, the app restarts through the close coordinator.
- A revoked token or a swapped certificate is final at startup — no retry; so is a revoked token
  on a live stream (`noteRevoked`). The reason stays until the device pairs again.
- A device set to client mode starts no backends, reaps no orphans and skips startup migrations,
  paired or not (`isThinClientDevice`) — on one box the reap would kill the workstation's processes.
- `rendersWorkstation()` means connected at startup; `isThinClient()` also counts a client that fell
  back to local — that gates Schedules, Trial Runs and the legacy Channels migration.

## Two instances on one machine (dev)

Run the workstation with `npm run dev` in host mode. Write `"remoteKernelMode": "client"` into the
client's userData settings before its first launch (an `off` client would start the shared
backends), start it against the same dev server, then pair in Settings. "Save and restart"
relaunches an unpackaged client without its entry script, so start it again by hand:

```bash
XAUTHORITY=~/.Xauthority HOME=/tmp/aipg-client-home DISPLAY=:1 \
  VITE_DEV_SERVER_URL=http://localhost:25413 VITE_DEBUG_TOOLS=true NODE_ENV=development \
  ./node_modules/.bin/electron --no-sandbox dist/main/main.js \
  --user-data-dir=/tmp/aipg-client-home/.config/ai-playground
```

- The LFM2.5 test model's 1024-token window is too small for the Pi-backed presets — demo with
  Qwen3.5-4B, thinking off.
