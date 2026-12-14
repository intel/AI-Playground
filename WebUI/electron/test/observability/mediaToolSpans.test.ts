import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp',
    isPackaged: false,
    getAppPath: () => '/tmp',
  },
}))

const { noteSpanEnd, noteSpanStart, openMediaToolSpan } =
  await import('../../observability/mediaToolSpans.ts')

/** A span as a processor sees it: Pi sets the type at creation. */
function toolSpan(name: string, spanId: string) {
  return {
    name,
    attributes: { 'lmnr.span.type': 'TOOL' },
    spanContext: () => ({ spanId }),
  }
}

describe('open media tool spans', () => {
  it('tracks a Pi media tool span until it ends', () => {
    const media = toolSpan('media', 'aa')
    noteSpanStart(media)
    expect(openMediaToolSpan()).toBe(media)
    noteSpanEnd(media)
    expect(openMediaToolSpan()).toBeUndefined()
  })

  it('tracks an AI SDK tool span, which has no type yet at start', () => {
    const tool = { name: 'ai.tool comfyUI', attributes: {}, spanContext: () => ({ spanId: 'bb' }) }
    noteSpanStart(tool)
    expect(openMediaToolSpan()).toBe(tool)
    noteSpanEnd(tool)
  })

  it('hands out the oldest open one, which is the run being served', () => {
    const first = toolSpan('media', 'aa')
    const second = toolSpan('media', 'bb')
    noteSpanStart(first)
    noteSpanStart(second)
    expect(openMediaToolSpan()).toBe(first)
    noteSpanEnd(first)
    expect(openMediaToolSpan()).toBe(second)
    noteSpanEnd(second)
  })

  it('ignores tool spans that are not media ones', () => {
    const other = toolSpan('read', 'cc')
    noteSpanStart(other)
    expect(openMediaToolSpan()).toBeUndefined()
    noteSpanEnd(other)
  })
})
