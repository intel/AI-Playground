import type { LlamaCppTimings } from '../chat/turnEngine.ts'
import { computeWindowSince } from '../adapters/hardware/computeMetrics.ts'
import type { AgentModeModelConfig } from '@/types/agentIpc'
import type { TurnSummary } from './piStreamTranslate.ts'

/** What an answer's metrics footer shows. */
export type AnswerMetrics = Pick<TurnSummary, 'timings' | 'compute'>

/** Enough to hold the final SSE event, which carries usage and timings. */
const TAIL_LIMIT = 16_384
/** A JSON completion is parsed whole; anything larger is not a reply worth timing. */
const JSON_BODY_LIMIT = 4 * 1024 * 1024

export type CallTimer = {
  write(chunk: Uint8Array): void
  /** The call's speeds, or null when the body never carried them. */
  end(): LlamaCppTimings | null
}

/** Times one completion from its response body, streamed (SSE) or a single JSON object. */
export function callTimer(startedAt: number, streaming = true): CallTimer {
  const decoder = new TextDecoder()
  let firstChunkAt = 0
  let text = ''
  return {
    write(chunk) {
      if (!firstChunkAt) firstChunkAt = Date.now()
      text += decoder.decode(chunk, { stream: true })
      if (streaming) text = text.slice(-TAIL_LIMIT)
      else if (text.length > JSON_BODY_LIMIT) text = ''
    },
    end() {
      if (streaming) return summarize(lastEvent(text), startedAt, firstChunkAt, Date.now())
      // Without a first token to time, only llama.cpp's own numbers split prefill from generation.
      const final = parseFinal(text)
      return final?.timings?.predicted_per_second !== undefined
        ? summarize(final, startedAt, 0, 0)
        : null
    },
  }
}

/**
 * A turn's calls in the shape of a chat answer's timings: generation summed over
 * every call, and the first call's prefill as the time to the first token.
 */
export function turnTimings(calls: LlamaCppTimings[]): LlamaCppTimings | undefined {
  const first = calls[0]
  if (!first) return undefined
  const sum = (key: keyof LlamaCppTimings) => calls.reduce((total, call) => total + call[key], 0)
  const promptN = sum('prompt_n')
  const promptMs = sum('prompt_ms')
  return {
    ...rates(promptN, promptMs, sum('predicted_n'), sum('predicted_ms')),
    cache_n: sum('cache_n'),
    prompt_ms: first.prompt_ms,
  }
}

/** A cloud turn ran on someone else's card, so it gets no compute window. */
export function answerMetrics(
  modelConfig: AgentModeModelConfig,
  calls: LlamaCppTimings[],
  startedAt: number,
): AnswerMetrics {
  const timings = turnTimings(calls)
  if (modelConfig.source === 'cloud') return timings ? { timings } : {}
  const compute = computeWindowSince(startedAt, modelConfig.deviceName)
  return { ...(timings ? { timings } : {}), compute }
}

export type AnswerMetricsCollector = {
  record(timings: LlamaCppTimings): void
  /** Starts the compute window; calls recorded before it still count. */
  start(): void
  metrics(): AnswerMetrics
}

/** Collects a turn's calls from a callback, for a harness whose calls do not pass our fetch. */
export function answerMetricsCollector(modelConfig: AgentModeModelConfig): AnswerMetricsCollector {
  const calls: LlamaCppTimings[] = []
  let startedAt = Date.now()
  return {
    record: (timings) => calls.push(timings),
    start: () => (startedAt = Date.now()),
    metrics: () => answerMetrics(modelConfig, calls, startedAt),
  }
}

function rates(
  promptN: number,
  promptMs: number,
  predictedN: number,
  predictedMs: number,
): LlamaCppTimings {
  return {
    cache_n: 0,
    prompt_n: promptN,
    prompt_ms: promptMs,
    prompt_per_token_ms: promptN > 0 ? promptMs / promptN : 0,
    prompt_per_second: promptMs > 0 ? (promptN / promptMs) * 1000 : 0,
    predicted_n: predictedN,
    predicted_ms: predictedMs,
    predicted_per_token_ms: predictedN > 0 ? predictedMs / predictedN : 0,
    predicted_per_second: predictedMs > 0 ? (predictedN / predictedMs) * 1000 : 0,
  }
}

type FinalChunk = {
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  timings?: Partial<LlamaCppTimings>
}

/**
 * llama.cpp's own numbers when it sent them (it separates prefill from
 * generation and reports the prompt cache hit); otherwise the same split
 * measured from the outside — prompt tokens over the wait for the first byte,
 * completion tokens over the rest.
 */
function summarize(
  final: FinalChunk | null,
  startedAt: number,
  firstChunkAt: number,
  endedAt: number,
): LlamaCppTimings | null {
  if (!final) return null
  const own = final.timings
  if (own?.predicted_per_second !== undefined) {
    return {
      cache_n: own.cache_n ?? 0,
      prompt_n: own.prompt_n ?? final.usage?.prompt_tokens ?? 0,
      prompt_ms: own.prompt_ms ?? 0,
      prompt_per_token_ms: own.prompt_per_token_ms ?? 0,
      prompt_per_second: own.prompt_per_second ?? 0,
      predicted_n: own.predicted_n ?? final.usage?.completion_tokens ?? 0,
      predicted_ms: own.predicted_ms ?? 0,
      predicted_per_token_ms: own.predicted_per_token_ms ?? 0,
      predicted_per_second: own.predicted_per_second,
    }
  }
  if (!final.usage || !firstChunkAt) return null
  return rates(
    final.usage.prompt_tokens ?? 0,
    firstChunkAt - startedAt,
    final.usage.completion_tokens ?? 0,
    endedAt - firstChunkAt,
  )
}

function parseFinal(json: string): FinalChunk | null {
  try {
    const parsed: unknown = JSON.parse(json)
    return parsed && typeof parsed === 'object' ? (parsed as FinalChunk) : null
  } catch {
    return null
  }
}

/** The last SSE event in the tail that parses as JSON — `[DONE]` does not. */
function lastEvent(tail: string): FinalChunk | null {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line.startsWith('data:')) continue
    const payload = line.slice('data:'.length).trim()
    if (!payload.startsWith('{')) continue
    const final = parseFinal(payload)
    // A truncated first line of the tail: keep looking further back.
    if (final) return final
  }
  return null
}
