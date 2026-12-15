import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { timingSafeEqual } from 'node:crypto'
import { openAiApiBase } from '@/lib/inferenceApiBase'
import { HERMES_PROXY_MODEL } from '../../adapters/backends/hermesConfig.ts'
import { outputBudgetFor } from '../piOutputBudget.ts'
import { callTimer } from '../callTiming.ts'
import type { LlamaCppTimings } from '../../chat/turnEngine.ts'

// Hermes reads its `base_url` once, when the gateway starts, but AIPG's LLM server moves port on
// every GPU swap. The proxy is the fixed address it is given; each request is re-rooted on the
// server as it stands, the same thing piLocalEndpoint.ts does for Pi.

export type HermesProxyTarget = {
  /** The id Hermes knows this model by (`hermesModelId`); its own requests name any id. */
  id?: string
  /** The live OpenAI-compatible root, read per request. */
  baseUrl: () => string | undefined
  /** The model id the server actually loaded; every body is rewritten to it. */
  model: string
  /** Sent upstream in place of Hermes' own bearer, which only ever authenticates to this proxy. */
  headers?: Record<string, string>
  /** Recommended sampling for that model, merged over every completion body. */
  samplingParams?: Record<string, unknown>
  /** A local server, whose depth rides `chat_template_kwargs`; Hermes' own effort is dropped. */
  local?: boolean
  contextWindow?: number
  /** Output cap for a request that names none; Hermes sends none, so a looping model runs to n_ctx. */
  maxOutputTokens?: number
  /** Token counts of each completion the server answered, as it reported them. */
  onUsage?: (usage: CompletionUsage) => void
  /** Each completion's speeds, for the turn's metrics footer. */
  onCallTimings?: (timings: LlamaCppTimings) => void
}

export type CompletionUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

/** What serves requests no AIPG turn made (the dashboard's own chat); it loads before each. */
export type HermesIdleTarget = HermesProxyTarget & {
  /** Waits for the GPU and loads the model; the returned release runs when the reply ends. */
  prepare?: (signal: AbortSignal) => Promise<() => void>
}

export type HermesLlmProxyOptions = {
  /** Every model the dashboard's picker may offer, as Hermes ids. */
  listModels?: () => Promise<string[]>
}

export type HermesLlmProxy = {
  url: string
  key: string
  /** A running AIPG turn's model; null once the turn ends. */
  setTarget(target: HermesProxyTarget | null): void
  setIdleTarget(target: HermesIdleTarget | null): void
  close(): Promise<void>
}

const MAX_BODY_BYTES = 64 * 1024 * 1024
const HOP_HEADERS = new Set([
  'authorization',
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
])

function bearerMatches(header: string | undefined, key: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '')
  const expected = Buffer.from(key)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/** Rewrites a completion body for the live server: real model id, then the model's sampling on top. */
export function rewriteCompletionBody(
  body: Record<string, unknown>,
  target: HermesProxyTarget,
): Record<string, unknown> {
  const rewritten: Record<string, unknown> = {
    ...body,
    ...(target.samplingParams ?? {}),
    model: target.model,
  }
  // Hermes' side requests (session titles) turn reasoning off; the Session's thinking switch must
  // not turn it back on, or a one-line title thinks until Hermes times it out.
  if (body.reasoning_effort === 'none') {
    rewritten.chat_template_kwargs = {
      ...((rewritten.chat_template_kwargs as Record<string, unknown> | undefined) ?? {}),
      enable_thinking: false,
    }
  }
  // Hermes sends `medium` when no effort is configured, and templates that take only some levels
  // (Qwen4) reject it, costing a failed request per gateway start before Hermes drops the field.
  if (target.local) delete rewritten.reasoning_effort
  const uncapped = body.max_tokens === undefined && body.max_completion_tokens === undefined
  if (target.maxOutputTokens && uncapped) {
    rewritten.max_tokens = target.contextWindow
      ? outputBudgetFor(body, target.contextWindow, target.maxOutputTokens)
      : target.maxOutputTokens
  }
  if (body.stream === true) {
    const options = (body.stream_options ?? {}) as Record<string, unknown>
    rewritten.stream_options = { ...options, include_usage: true }
  }
  return rewritten
}

function usageOf(json: string): CompletionUsage | undefined {
  if (!json.includes('"usage"')) return undefined
  try {
    const usage = (JSON.parse(json) as { usage?: unknown }).usage
    return usage && typeof usage === 'object' ? (usage as CompletionUsage) : undefined
  } catch {
    return undefined
  }
}

/** Watches a completion response for its `usage` object without holding the whole body. */
function usageWatcher(streaming: boolean, report: (usage: CompletionUsage) => void) {
  const decoder = new TextDecoder()
  let pending = ''
  const scanLine = (line: string) => {
    if (!line.startsWith('data:')) return
    const usage = usageOf(line.slice(5).trim())
    if (usage) report(usage)
  }
  return {
    write(chunk: Uint8Array) {
      pending += decoder.decode(chunk, { stream: true })
      if (!streaming) {
        if (pending.length > MAX_BODY_BYTES) pending = ''
        return
      }
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      lines.forEach(scanLine)
    },
    end() {
      if (streaming) scanLine(pending)
      else {
        const usage = usageOf(pending)
        if (usage) report(usage)
      }
    },
  }
}

function timingWatcher(
  startedAt: number,
  streaming: boolean,
  report: (timings: LlamaCppTimings) => void,
) {
  const timer = callTimer(startedAt, streaming)
  return {
    write: (chunk: Uint8Array) => timer.write(chunk),
    end() {
      const timings = timer.end()
      if (timings) report(timings)
    },
  }
}

function guarded<T>(report: (value: T) => void): (value: T) => void {
  return (value) => {
    try {
      report(value)
    } catch {
      // a watcher callback must never break the reply it is reading
    }
  }
}

/** The dashboard keeps using a finished turn's model, but must not report into that turn. */
function withoutTurnCallbacks(target: HermesProxyTarget): HermesProxyTarget {
  const { onUsage: _onUsage, onCallTimings: _onCallTimings, ...rest } = target
  return rest
}

async function modelList(
  current: HermesProxyTarget | null,
  listModels: HermesLlmProxyOptions['listModels'],
): Promise<Record<string, unknown>[]> {
  const currentId = current?.id ?? HERMES_PROXY_MODEL
  const others = await (listModels?.() ?? Promise.resolve([])).catch(() => [] as string[])
  const ids = [...new Set([currentId, ...others])]
  return ids.map((id) => ({
    id,
    object: 'model',
    owned_by: 'aipg',
    ...(id === currentId && current?.contextWindow
      ? { context_length: current.contextWindow }
      : {}),
  }))
}

export async function startHermesLlmProxy(
  key: string,
  options: HermesLlmProxyOptions = {},
): Promise<HermesLlmProxy> {
  let turnTarget: HermesProxyTarget | null = null
  let idleTarget: HermesIdleTarget | null = null
  // Serves the dashboard when no Session told the proxy what to load, as before idle targets.
  let lastTurnTarget: HermesProxyTarget | null = null
  const current = (): HermesIdleTarget | null => turnTarget ?? idleTarget ?? lastTurnTarget

  const server = http.createServer(async (req, res) => {
    let release: (() => void) | undefined
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (!url.pathname.startsWith('/v1/')) return sendJson(res, 404, { error: 'not found' })
      if (!bearerMatches(req.headers.authorization, key)) {
        res.setHeader('connection', 'close')
        return sendJson(res, 401, { error: 'unauthorized' })
      }
      const body = await readBody(req)
      if (url.pathname === '/v1/models') {
        return sendJson(res, 200, {
          object: 'list',
          data: await modelList(current(), options.listModels),
        })
      }
      const target = current()
      const abort = new AbortController()
      res.on('close', () => abort.abort())
      if (target && target !== turnTarget && target.prepare) {
        release = await target.prepare(abort.signal)
      }
      const live = target?.baseUrl()
      if (!target || !live) {
        return sendJson(res, 503, { error: { message: 'No AI Playground model is loaded' } })
      }

      let payload: Buffer = body
      const contentType = req.headers['content-type'] ?? ''
      if (body.length > 0 && contentType.includes('json')) {
        const parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>
        if (typeof parsed === 'object' && parsed !== null && 'model' in parsed) {
          payload = Buffer.from(JSON.stringify(rewriteCompletionBody(parsed, target)))
        }
      }

      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(req.headers)) {
        if (!HOP_HEADERS.has(name) && typeof value === 'string') headers[name] = value
      }
      Object.assign(headers, target.headers)
      const upstreamPath = url.pathname.replace(/^\/v1/, '') + url.search
      const requestedAt = Date.now()
      const upstream = await fetch(`${openAiApiBase(live)}${upstreamPath}`, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : new Uint8Array(payload),
        signal: abort.signal,
      })
      const outHeaders: Record<string, string> = {}
      upstream.headers.forEach((value, name) => {
        if (!HOP_HEADERS.has(name) && name !== 'content-encoding') outHeaders[name] = value
      })
      res.writeHead(upstream.status, outHeaders)
      if (!upstream.body) return res.end()
      const completion = upstream.ok && upstreamPath.startsWith('/chat/completions')
      const streaming = (upstream.headers.get('content-type') ?? '').includes('event-stream')
      const watchers = completion
        ? [
            ...(target.onUsage ? [usageWatcher(streaming, guarded(target.onUsage))] : []),
            ...(target.onCallTimings
              ? [timingWatcher(requestedAt, streaming, guarded(target.onCallTimings))]
              : []),
          ]
        : []
      for await (const chunk of upstream.body) {
        res.write(chunk)
        for (const watcher of watchers) watcher.write(chunk)
      }
      for (const watcher of watchers) watcher.end()
      res.end()
    } catch (error) {
      if (res.headersSent) return res.destroy()
      sendJson(res, 502, { error: { message: `AI Playground proxy: ${String(error)}` } })
    } finally {
      release?.()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    key,
    setTarget(next) {
      turnTarget = next
      if (next) lastTurnTarget = withoutTurnCallbacks(next)
    },
    setIdleTarget(next) {
      idleTarget = next
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
