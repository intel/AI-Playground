import { AsyncLocalStorage } from 'node:async_hooks'
import { appLoggerInstance } from '../observability/logger.ts'
import type { LlamaCppTimings } from '../chat/turnEngine.ts'
import { callTimer } from './callTiming.ts'
import {
  recordAgentCallStats,
  type InferenceCallStats,
} from '../observability/laminarAttributes.ts'

// ── Agent-model HTTP: occupancy + optional timings ───────────────────────────
//
// Pi talks to the LLM with its own fetch, not the AI SDK wrapper in
// chatModelMain, so the GPU idle wait would otherwise stop llama-server
// mid-token. This wrapper counts matching local calls from dispatch until the
// body is drained (same lifetime as chatInferenceStreamsActive).
//
// Timings are read off calls to the endpoint this session registered, for the
// metrics footer of the turn that made the call and for Laminar.

const logger = appLoggerInstance
const LOG_SOURCE = 'laminar'

let installed = false
let innerFetch: typeof fetch | null = null
let occupancyEndpoint: (() => string) | null = null
let timingsEndpoint: (() => string) | null = null
let timingsEnabled = false
let activeCalls = 0
const turnCalls = new AsyncLocalStorage<LlamaCppTimings[]>()

/** Runs one turn's model calls, collecting each call's timings into `calls`. */
export function collectAgentCallTimings<T>(
  calls: LlamaCppTimings[],
  work: () => Promise<T>,
): Promise<T> {
  return turnCalls.run(calls, work)
}

export function piAgentCallsActive(): number {
  return activeCalls
}

/**
 * Count in-flight Pi calls to this local endpoint toward the GPU idle wait.
 * Idempotent; a later call re-points it at the model the next session runs on.
 */
export function trackAgentModelCalls(endpoint: () => string): void {
  occupancyEndpoint = endpoint
  install()
}

/**
 * Watch model calls to the agent's registered provider endpoint and report each
 * one's speeds. Idempotent; a later call re-points it at the endpoint of the
 * model the next session runs on.
 *
 * The endpoint is asked for per request rather than kept, because a local LLM
 * server relaunched mid-turn comes back on another port (see `localBaseUrl` in
 * piAgentManager.ts) — a remembered prefix would stop matching and every step
 * after the relaunch would lose its speeds.
 */
export function observeAgentModelCalls(endpoint: () => string): void {
  timingsEndpoint = endpoint
  timingsEnabled = true
  install()
}

export function resetAgentModelCallTrackingForTest(): void {
  if (innerFetch) {
    globalThis.fetch = innerFetch
    innerFetch = null
  }
  installed = false
  occupancyEndpoint = null
  timingsEndpoint = null
  timingsEnabled = false
  activeCalls = 0
}

function matches(endpoint: (() => string) | null, url: string): boolean {
  const prefix = endpoint?.().replace(/\/+$/, '')
  return Boolean(prefix && url.startsWith(prefix))
}

function beginOccupancy(): void {
  activeCalls++
}

function endOccupancy(): void {
  if (activeCalls > 0) activeCalls--
}

function install(): void {
  if (installed) return
  installed = true
  innerFetch = globalThis.fetch
  const original = innerFetch
  globalThis.fetch = async (input, init) => {
    const url = requestUrl(input)
    const occupancy = matches(occupancyEndpoint, url)
    const timings = timingsEnabled && matches(timingsEndpoint, url)
    if (!occupancy && !timings) return original(input, init)

    if (occupancy) beginOccupancy()
    const calls = turnCalls.getStore()
    const startedAt = Date.now()
    try {
      const response = await original(input, init)
      try {
        const timeThis = timings && response.ok && Boolean(response.body)
        if (!occupancy && !timeThis) return response
        return wrapAgentResponse(response, { occupancy, timings: timeThis, startedAt, calls })
      } catch (error) {
        logger.warn(`could not observe a model call: ${error}`, LOG_SOURCE)
        if (occupancy) endOccupancy()
        return response
      }
    } catch (error) {
      if (occupancy) endOccupancy()
      throw error
    }
  }
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function wrapAgentResponse(
  response: Response,
  opts: { occupancy: boolean; timings: boolean; startedAt: number; calls?: LlamaCppTimings[] },
): Response {
  if (!response.body) {
    if (opts.occupancy) endOccupancy()
    return response
  }
  let settled = false
  const settle = () => {
    if (settled) return
    settled = true
    if (opts.occupancy) endOccupancy()
  }
  const timer = opts.timings ? callTimer(opts.startedAt) : undefined
  const reader = response.body.getReader()
  const tracked = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          const timings = timer?.end()
          if (timings) {
            opts.calls?.push(timings)
            recordAgentCallStats(callStats(timings))
          }
          settle()
          controller.close()
          return
        }
        if (value) {
          timer?.write(value)
          controller.enqueue(value)
        }
      } catch (error) {
        settle()
        controller.error(error)
      }
    },
    cancel(reason) {
      settle()
      return reader.cancel(reason)
    },
  })
  return new Response(tracked, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

function callStats(timings: LlamaCppTimings): InferenceCallStats {
  return {
    prefillTokensPerSecond: timings.prompt_per_second,
    generationTokensPerSecond: timings.predicted_per_second,
    promptMs: timings.prompt_ms,
    predictedMs: timings.predicted_ms,
    cacheTokens: timings.cache_n,
  }
}
