import { afterEach, describe, expect, it, vi } from 'vitest'
import { LLAMA_TIMINGS } from './llamaTimingsFixture'

const computeWindowSince = vi.fn((_since: number, _hint?: string) => ({ sampleCount: 1 }))
vi.mock('../../adapters/hardware/computeMetrics.ts', () => ({ computeWindowSince }))

const { answerMetricsCollector, callTimer } = await import('../../agent/callTiming')

const bytes = (text: string) => new TextEncoder().encode(text)

afterEach(() => {
  vi.useRealTimers()
  computeWindowSince.mockClear()
})

describe('callTimer', () => {
  it("reads llama.cpp's timings off a streamed completion's last event", () => {
    const timer = callTimer(Date.now())
    timer.write(bytes('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'))
    timer.write(bytes(`data: {"choices":[],"timings":${JSON.stringify(LLAMA_TIMINGS)}}\n\n`))
    timer.write(bytes('data: [DONE]\n\n'))
    expect(timer.end()).toEqual(LLAMA_TIMINGS)
  })

  it("reads llama.cpp's timings off a JSON completion", () => {
    const timer = callTimer(Date.now(), false)
    const body = JSON.stringify({ choices: [], timings: LLAMA_TIMINGS })
    timer.write(bytes(body.slice(0, 20)))
    timer.write(bytes(body.slice(20)))
    expect(timer.end()).toEqual(LLAMA_TIMINGS)
  })

  it('has no timings for a JSON completion that carries only usage', () => {
    const timer = callTimer(Date.now(), false)
    timer.write(bytes(JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 5 } })))
    expect(timer.end()).toBeNull()
  })
})

describe('answerMetricsCollector', () => {
  it('sums the recorded calls and starts the compute window when the run starts', () => {
    vi.useFakeTimers({ now: 1_000 })
    const collector = answerMetricsCollector({
      source: 'local',
      model: 'm.gguf',
      baseUrl: 'http://127.0.0.1:1',
      deviceName: 'Arc',
    })
    vi.setSystemTime(5_000)
    collector.start()
    collector.record(LLAMA_TIMINGS)
    collector.record(LLAMA_TIMINGS)

    expect(collector.metrics()).toMatchObject({
      timings: { predicted_n: 68, prompt_n: 800, prompt_ms: 120 },
      compute: { sampleCount: 1 },
    })
    expect(computeWindowSince).toHaveBeenCalledWith(5_000, 'Arc')
  })

  it('gives a cloud turn its timings but no compute window', () => {
    const collector = answerMetricsCollector({
      source: 'cloud',
      model: 'gpt',
      upstreamBaseUrl: 'https://example.invalid',
    } as Parameters<typeof answerMetricsCollector>[0])
    collector.record(LLAMA_TIMINGS)
    expect(collector.metrics()).toEqual({ timings: expect.any(Object) })
    expect(computeWindowSince).not.toHaveBeenCalled()
  })
})
