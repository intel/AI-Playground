# Laminar tracing

> Keep current: when you change behavior described here, update this file in the same commit.

[Laminar](https://github.com/lmnr-ai/lmnr) (an OpenTelemetry trace viewer) receives every Pi agent
run and AI SDK chat turn, so an agentic change is judged by the turn's shape — steps, tool calls,
prompt tokens and cache reuse per step. Developer opt-in: no config file, nothing imported or sent.

## Switch and configuration

`electron/observability/laminar.ts` reads `WebUI/external/laminar.dev.json`, then
`laminar.localhost.json` (both gitignored; copy `laminar.dev.example.json`).

```json
{
  "projectApiKey": "<from that instance's project settings>",
  "baseUrl": "https://api.laminar.aipg.aws.thenerdgroup.ai",
  "httpPort": 443,
  "grpcPort": 8443
}
```

- The config file is the only switch, read once — it is an opt-in placed before the app starts.
- `baseUrl` carries no port; defaults are `http://localhost`, 8000 / 8001 — the SDK sends traces and
  metadata to different ports, and the defaults are the compose stack's, so local needs only a key.
- Every failure path logs a warning and leaves tracing off — observability must never cost a turn
  or a startup.
- An installed build traces too: drop the file into its `resources` folder (beside `models.json`)
  — the turns worth tracing happen on test machines. No config is ever shipped, so no API key can
  ride along in an installer.
- `@lmnr-ai/lmnr` and `@lmnr-ai/pi-extension` are `dependencies`, `asarUnpack`ed, and imported
  dynamically — Pi loads the extension from TypeScript source through jiti, which needs a real path,
  and a build that lacks the SDK must lose its traces, not its startup.
- `lmnr-cli` and `giget` are excluded in `build/build-config.json` — the SDK never loads them, and
  `giget` bundles a vulnerable node-tar that `npm audit` cannot see.

## SDK initialization

`initLaminarTracing()` runs in main at startup, before any Pi session, and wraps the exporter in a
stamping span processor (`stampingSpanProcessor`).

- Main initializes the SDK first, with explicit ports — the Pi extension's own `initTracing` passes
  only `baseUrl` (so a self-hosted instance would get the cloud's ports) and is a no-op once
  initialized.
- `forceHttp: true` — the gRPC exporter needs a native addon inside Electron.
- The stamping processor is a plain object wrapping a `LaminarSpanProcessor`, never a subclass —
  `Laminar.initialize` unwraps its own class and discards the object, hooks included.

## Agent turns

Laminar's own Pi extension traces each run, added through `additionalExtensionPaths` in
`electron/agent/piSessionLifecycle.ts`: `pi agent run` → `LLM call (turn N)` + one span per tool,
with `gen_ai.usage.*` including `cache_read_input_tokens`.

- The extension is wired in by the harness, not as a capability — it is not a per-session user
  choice.
- The agent's trace context is a getter (`traceContext` in `piModelRuntime.ts`) read per span, and
  `reapplySession` re-sets it — thinking can go off mid-run, and another session's turn may have
  run in between.
- Call speeds come from `piCallTiming.ts`, a `fetch` wrapper that reads the final SSE event of each
  call to the session's endpoint — Pi does not call through the AI SDK, so there is no hook to read
  them from.
- Every llama.cpp agent turn asks for `timings_per_token: true` (`copySamplingParams`) — the
  metrics footer needs it as well as tracing.
- The endpoint matched for timings is asked for per request — the local LLM server can come back on
  another port mid-turn, and a remembered prefix would drop every later step's speeds.

## Chat turns

Chat inference runs in main, so `registerMainChatTelemetry()` registers Laminar's
`LaminarAiSdkTelemetry` against the AI SDK's global registry (`registerTelemetry`). Spans:
`ai.streamText` → `ai.llm model.chat:<model>`.

- The context rides the request (`trace`, from `chatTraceContext()` in `src/lib/chatModel.ts`) into
  `noteMainChatTurnContext` — built from the same `chatTemplateKwargs` as the body, so it is true.
- `turnEngine.ts` passes llama.cpp's `timings` (off raw chunks) to `noteLlamaCppChatTimings` before
  the call ends — `onLanguageModelCallEnd` ends the LLM span synchronously, so stats must already
  be recorded for the processor to stamp them.

## Media specialist (delegated runs)

`runMediaAgentInMain` (`electron/chat/mediaAgentRunner.ts`) is a nested AI SDK run
(`src/lib/toolAgent.ts`) inside a media tool call of the parent turn. It calls
`noteMainChatTurnContext(request.model.trace)` and `markDelegatedMediaRun()` before running.

- The run's `onStart` is created inside `Laminar.withSpan(openMediaToolSpan())`
  (`underMediaToolCall`) — the AI SDK reads its parent off the OTel context, which nothing sets, so
  the specialist's calls would otherwise form a separate trace.
- The delegated flag is spent on one `onStart` — the parent may be Pi, which never starts an AI SDK
  run that would clear it, so a lingering flag would adopt the next unrelated AI SDK call.

## What gets stamped

`electron/observability/laminarAttributes.ts` stamps both surfaces from the processor's `onStart`
(trace metadata, `lmnr.association.properties.metadata.<key>`) and `onEnd` (LLM-span numbers, run
totals).

| Where          | Key                                                                   | Value                                                       |
| -------------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| trace metadata | `hostname`                                                            | `os.hostname()`, on every root span                         |
| trace metadata | `backend`, `cloudProvider`                                            | `llamaCPP` / `openVINO` / `cloud`, provider id if cloud     |
| trace metadata | `device`, `deviceName`                                                | selected device id and display name, local only             |
| trace metadata | `backendVersion`, `serverArgs`                                        | build/version and the LLM server's full command line, local |
| trace metadata | `preset`                                                              | preset the turn was held with                               |
| trace metadata | `agentType`, `capabilities`, `appSession`, `game`, `gameId`           | agent run identity                                          |
| trace metadata | `genTps`, `prefillTps`, `llmCalls`                                    | whole-run speeds and call count, on the run's root          |
| trace metadata | `gpuUtilPeak`, `gpuMemPeakMib`, `hostMemPeakMib`                      | peaks over the run (`docs/compute-resource-metrics.md`)     |
| LLM span       | `aipg.thinking`, `aipg.reasoning_effort`                              | what the template was asked for                             |
| LLM span       | `gen_ai.request.temperature` / `top_p` / `max_tokens`                 | sampling that rode the request                              |
| LLM span       | `aipg.prefill_tokens_per_second`, `aipg.generation_tokens_per_second` | the two speeds, kept apart                                  |
| LLM span       | `aipg.prompt_ms`, `aipg.predicted_ms`, `aipg.cache_n`                 | what those speeds were computed from                        |
| LLM span       | `aipg.gpu.*`, `aipg.host.*`                                           | util / memory over the call                                 |

- Stamping goes through the processor, not `Laminar.setSpanAttributes()` — neither Pi's extension
  nor the AI SDK integration puts its spans on the OTel context, but both create them via the
  tracer.
- Trace metadata is stamped on root spans only: `pi agent run` for an agent run, `ai.streamText`
  for a chat turn.
- `hostname` is stamped even without a turn context, and version / launch line come off the live
  service (`llmServerSnapshot.ts`) — two test boxes must never look interchangeable.
- Speeds prefer llama.cpp's own `timings` (prefill vs generation, `cache_n`); OVMS and cloud fall
  back to prompt tokens over time-to-first-token and completion tokens over the rest.
- A call is timed from before `fetch` resolves — streaming servers send headers with the first
  token, so timing the response object reports absurd prefill speeds.

## Run identity and run totals

`electron/agent/agentRunIdentity.ts` builds the agent run's identity; `piTurnRunner.ts` registers
it per turn.

- The root span `pi agent run` is renamed to `<preset> · <game>` — the Traces list shows only root
  name and metadata, so otherwise every run reads the same. Only that span name is ever renamed.
- `agentType` is derived from capabilities, not the preset name — a rebranded preset keeps it.
- The identity is a getter registered per turn — the agent names its game mid-run, and a resumed
  session may have a new name or preset. Metadata merges last-write-wins; `gameId` never moves.
- The preset is the remembered agent preset (`config.presetName`), never the live active one — the
  user may click another preset mid-turn.
- Run totals are summed here — a Traces-list column is an expression over the trace row and
  cannot reach child spans. Total tokens over total time, so short replies do not skew the mean.
- Tokens are recovered from each call's speed × duration, not `gen_ai.usage.*` — the total then
  cannot disagree with its spans, and cache-served prompt tokens do not count as prefill.
- Totals go on the run's root (`pi agent run` or a root `ai.*Text`/`ai.*Object`, by span id) — it
  ends last and metadata merges last-write-wins. A delegated specialist's calls count too.

Traces-list custom columns (save the layout as a table view):

| Column        | SQL (`dataType: number`)                         |
| ------------- | ------------------------------------------------ |
| Gen tok/s     | `simpleJSONExtractFloat(metadata, 'genTps')`     |
| Prefill tok/s | `simpleJSONExtractFloat(metadata, 'prefillTps')` |
| LLM calls     | `simpleJSONExtractFloat(metadata, 'llmCalls')`   |

## Media tool spans

`electron/observability/mediaToolSpans.ts` tracks open media tool spans from the stamping
processor, and `openMediaToolSpan()` hands the delegated run its parent.

- Recognized by name at start (`media`, `generateImage`, `editImage`, `comfyUI`,
  `comfyUiImageEdit`; AI SDK ones prefixed `ai.tool `) — the AI SDK sets the span type one statement
  after creation.
- The **oldest** open one is the parent — parallel tool calls (a spritesheet) are served one at a
  time in call order by the orchestrator, so the oldest is the one running.
- ComfyUI work (backend start, GPU swap, model load, generation) is not spanned; it shows only as
  the media tool span's duration.

## Running and verifying

Local instance (compose stack, ~28 GB of images; UI on :5667, ingestion :8000 / :8001):

```bash
git clone https://github.com/lmnr-ai/lmnr ../lmnr && cd ../lmnr
cp .env.example .env   # set LLM_* (only Laminar's own AI features use them)
docker compose up -d
```

Put its project key in `laminar.localhost.json`. The team instance is
`https://laminar.aipg.aws.thenerdgroup.ai` (ingestion
`https://api.laminar.aipg.aws.thenerdgroup.ai`, ports 443 / 8443), key in `laminar.dev.json`. Cap
container logs in a `docker-compose.override.yml` — a full disk stops ingestion and reads like the
app broke.

Check the main log for `[laminar]: tracing to <endpoint>`, run one chat and one agent turn, then
query rather than guess (ClickHouse on a local stack, or Laminar's SQL editor):

```sql
SELECT
  name,
  JSONExtractString(attributes, 'lmnr.association.properties.metadata.hostname') AS host,
  JSONExtractString(attributes, 'lmnr.association.properties.metadata.backend') AS backend,
  JSONExtractFloat(attributes, 'aipg.prefill_tokens_per_second') AS prefill_tps,
  JSONExtractFloat(attributes, 'aipg.generation_tokens_per_second') AS gen_tps,
  JSONExtractString(attributes, 'aipg.thinking') AS thinking
FROM default.spans
WHERE span_type = 1
ORDER BY start_time DESC
LIMIT 20
```
