import { appLoggerInstance } from './logger.ts'

// ── Open media tool spans ────────────────────────────────────────────────────
//
// A delegated AI SDK run (the media specialist) belongs under the media tool
// call it serves, but neither Pi nor the AI SDK puts its tool spans on the
// OpenTelemetry active context. Both create them through the SDK's tracer,
// though, so the stamping span processor sees every one: `noteSpanStart`
// remembers the open media TOOL spans and `openMediaToolSpan` hands out the
// oldest.
//
// Oldest, not newest, because models ask for a whole spritesheet at once and
// both harnesses dispatch those tool calls in parallel, while the orchestrator's
// queue runs them one at a time in call order. The oldest open media TOOL span
// is therefore the call whose work is running.

const logger = appLoggerInstance
const LOG_SOURCE = 'laminar'

const SPAN_TYPE = 'lmnr.span.type'

/** AI SDK tool spans are named after the tool, behind this prefix. */
const AI_SDK_TOOL_PREFIX = 'ai.tool '

/**
 * The agent's media tools (`media`, or `generateImage` / `editImage` with
 * delegation off) and chat's (`comfyUI`, `comfyUiImageEdit`).
 */
const MEDIA_TOOLS = new Set(['media', 'generateImage', 'editImage', 'comfyUI', 'comfyUiImageEdit'])

/** What a span processor hands over, as far as this file cares. */
type ProcessedSpan = {
  name?: string
  attributes?: Record<string, unknown>
  spanContext?: () => { spanId?: string }
}

/** Open media TOOL spans, oldest first (Map keeps insertion order). */
const openToolSpans = new Map<string, ProcessedSpan>()

export function noteSpanStart(started: unknown): void {
  try {
    const span = started as ProcessedSpan
    if (!isMediaToolSpan(span)) return
    const id = span.spanContext?.().spanId
    if (id) openToolSpans.set(id, span)
  } catch (error) {
    logger.warn(`could not track a tool span: ${error}`, LOG_SOURCE)
  }
}

export function noteSpanEnd(ended: unknown): void {
  try {
    const id = (ended as ProcessedSpan).spanContext?.().spanId
    if (id) openToolSpans.delete(id)
  } catch (error) {
    logger.warn(`could not untrack a tool span: ${error}`, LOG_SOURCE)
  }
}

/**
 * A Pi TOOL span carries its type from creation; the AI SDK integration sets it
 * one statement later, after the tracer (and this processor) has already run —
 * so its name is all there is to go on at start.
 */
function isMediaToolSpan(span: ProcessedSpan): boolean {
  const name = span.name ?? ''
  if (name.startsWith(AI_SDK_TOOL_PREFIX)) {
    return MEDIA_TOOLS.has(name.slice(AI_SDK_TOOL_PREFIX.length))
  }
  return span.attributes?.[SPAN_TYPE] === 'TOOL' && MEDIA_TOOLS.has(name)
}

/** The media tool call whose work is running: the oldest open one. */
export function openMediaToolSpan(): ProcessedSpan | undefined {
  for (const span of openToolSpans.values()) return span
  return undefined
}
