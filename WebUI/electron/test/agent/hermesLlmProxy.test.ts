import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  rewriteCompletionBody,
  startHermesLlmProxy,
  type HermesLlmProxy,
} from '../../agent/hermes/hermesLlmProxy'
import { LLAMA_TIMINGS as TIMINGS } from './llamaTimingsFixture'

// Hermes is given one fixed base URL for a whole app run; the proxy must follow AIPG's LLM server
// when it moves port and rewrite every body to the model that server actually loaded.

type Fake = {
  url: string
  bodies: Record<string, unknown>[]
  headers: http.IncomingHttpHeaders[]
  close: () => Promise<void>
}

async function fakeServer(reply: string): Promise<Fake> {
  const bodies: Record<string, unknown>[] = []
  const headers: http.IncomingHttpHeaders[] = []
  const server = http.createServer(async (req, res) => {
    headers.push(req.headers)
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    if (raw) bodies.push(body)
    const usage = { prompt_tokens: 1200, completion_tokens: 34 }
    if (body.stream === true) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n')
      // split mid-line, as a real stream can be
      res.write(`data: {"choices":[],"usa`)
      res.end(
        `ge":${JSON.stringify(usage)},"timings":${JSON.stringify(TIMINGS)}}\n\ndata: [DONE]\n\n`,
      )
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ reply, path: req.url, usage, timings: TIMINGS }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    bodies,
    headers,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

const KEY = 'test-key-0123456789abcdef'
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

async function proxy(options?: Parameters<typeof startHermesLlmProxy>[1]): Promise<HermesLlmProxy> {
  const started = await startHermesLlmProxy(KEY, options)
  cleanup.push(started.close)
  return started
}

function complete(p: HermesLlmProxy, key = KEY) {
  return fetch(`${p.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'aipg-local', temperature: 0.2, messages: [] }),
  })
}

describe('Hermes LLM proxy', () => {
  it('rejects a request without the key', async () => {
    const p = await proxy()
    expect((await complete(p, 'wrong-key-0123456789abc')).status).toBe(401)
  })

  it('answers 503 while no model is loaded', async () => {
    const p = await proxy()
    expect((await complete(p)).status).toBe(503)
  })

  const listed = async (p: HermesLlmProxy) => {
    const res = await fetch(`${p.url}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } })
    return ((await res.json()) as { data: { id: string; context_length?: number }[] }).data
  }

  it('lists the alias until a model is chosen', async () => {
    const p = await proxy()
    p.setTarget({ baseUrl: () => undefined, model: 'real.gguf', contextWindow: 131072 })
    expect((await listed(p))[0]).toMatchObject({ id: 'aipg-local', context_length: 131072 })
  })

  it('lists the current model first, then every model the picker may switch to', async () => {
    const p = await proxy({ listModels: async () => ['llamaCPP/a.gguf', 'llamaCPP/b.gguf'] })
    p.setTarget({
      id: 'llamaCPP/b.gguf',
      baseUrl: () => undefined,
      model: 'b.gguf',
      contextWindow: 65536,
    })
    expect(await listed(p)).toEqual([
      { id: 'llamaCPP/b.gguf', object: 'model', owned_by: 'aipg', context_length: 65536 },
      { id: 'llamaCPP/a.gguf', object: 'model', owned_by: 'aipg' },
    ])
  })

  it("serves the dashboard's own chats with the idle model, loaded and released per request", async () => {
    const upstream = await fakeServer('idle')
    cleanup.push(upstream.close)
    const p = await proxy()
    const steps: string[] = []
    p.setIdleTarget({
      baseUrl: () => upstream.url,
      model: 'idle.gguf',
      prepare: async () => {
        steps.push('admitted')
        return () => steps.push('released')
      },
    })
    expect((await (await complete(p)).json()) as { reply: string }).toMatchObject({ reply: 'idle' })
    expect(upstream.bodies[0].model).toBe('idle.gguf')
    expect(steps).toEqual(['admitted', 'released'])
  })

  it('lets a running turn win over the idle model, and hands back once it ends', async () => {
    const turn = await fakeServer('turn')
    const idle = await fakeServer('idle')
    cleanup.push(turn.close, idle.close)
    const p = await proxy()
    const prepare = vi.fn(async () => () => undefined)
    p.setIdleTarget({ baseUrl: () => idle.url, model: 'idle.gguf', prepare })
    p.setTarget({ baseUrl: () => turn.url, model: 'turn.gguf' })
    expect(((await (await complete(p)).json()) as { reply: string }).reply).toBe('turn')
    expect(prepare).not.toHaveBeenCalled()
    p.setTarget(null)
    expect(((await (await complete(p)).json()) as { reply: string }).reply).toBe('idle')
    expect(prepare).toHaveBeenCalledOnce()
  })

  it('sends a cloud provider its own key instead of the proxy key', async () => {
    const upstream = await fakeServer('cloud')
    cleanup.push(upstream.close)
    const p = await proxy()
    p.setTarget({
      baseUrl: () => upstream.url,
      model: 'gpt-x',
      headers: { authorization: 'Bearer sk-cloud' },
    })
    expect((await complete(p)).status).toBe(200)
    expect(upstream.headers[0].authorization).toBe('Bearer sk-cloud')
    expect(upstream.bodies[0].model).toBe('gpt-x')
  })

  it('follows the live server when it moves and rewrites model and sampling', async () => {
    const first = await fakeServer('first')
    const second = await fakeServer('second')
    cleanup.push(first.close, second.close)
    let live = first.url
    const p = await proxy()
    p.setTarget({
      baseUrl: () => live,
      model: 'LFM2.5-350M-Q4_K_M.gguf',
      samplingParams: { top_k: 20 },
    })

    const a = (await (await complete(p)).json()) as { reply: string; path: string }
    expect(a).toMatchObject({ reply: 'first', path: '/v1/chat/completions' })
    live = second.url
    const b = (await (await complete(p)).json()) as { reply: string }
    expect(b.reply).toBe('second')

    expect(first.bodies[0]).toMatchObject({
      model: 'LFM2.5-350M-Q4_K_M.gguf',
      top_k: 20,
      temperature: 0.2,
    })
    expect(second.bodies).toHaveLength(1)
  })

  it('asks a streaming server for usage and reports it from both reply shapes', async () => {
    const upstream = await fakeServer('ok')
    cleanup.push(upstream.close)
    const seen: unknown[] = []
    const p = await proxy()
    p.setTarget({ baseUrl: () => upstream.url, model: 'm.gguf', onUsage: (u) => seen.push(u) })

    await (await complete(p)).text()
    const streamed = await fetch(`${p.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'aipg-local', stream: true, messages: [] }),
    })
    expect(await streamed.text()).toContain('[DONE]')

    expect(upstream.bodies[1]).toMatchObject({ stream_options: { include_usage: true } })
    expect(seen).toEqual([
      { prompt_tokens: 1200, completion_tokens: 34 },
      { prompt_tokens: 1200, completion_tokens: 34 },
    ])
  })

  it("reports llama.cpp's timings of a JSON and a streamed completion", async () => {
    const upstream = await fakeServer('ok')
    cleanup.push(upstream.close)
    const seen: unknown[] = []
    const p = await proxy()
    p.setTarget({
      baseUrl: () => upstream.url,
      model: 'm.gguf',
      onCallTimings: (timings) => seen.push(timings),
    })

    await (await complete(p)).text()
    const streamed = await fetch(`${p.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'aipg-local', stream: true, messages: [] }),
    })
    expect(await streamed.text()).toContain('[DONE]')

    expect(seen).toEqual([TIMINGS, TIMINGS])
  })

  it("serves the dashboard with a finished turn's model without reporting into that turn", async () => {
    const upstream = await fakeServer('after')
    cleanup.push(upstream.close)
    const onUsage = vi.fn()
    const onCallTimings = vi.fn()
    const p = await proxy()
    p.setTarget({ baseUrl: () => upstream.url, model: 'turn.gguf', onUsage, onCallTimings })
    p.setTarget(null)

    expect((await (await complete(p)).json()) as { reply: string }).toMatchObject({
      reply: 'after',
    })
    expect(upstream.bodies[0].model).toBe('turn.gguf')
    expect(onUsage).not.toHaveBeenCalled()
    expect(onCallTimings).not.toHaveBeenCalled()
  })

  it('reports no timings for a stream the server cut off', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', () => res.destroy())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanup.push(() => new Promise((resolve) => server.close(() => resolve())))
    const onCallTimings = vi.fn()
    const p = await proxy()
    p.setTarget({
      baseUrl: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      model: 'm.gguf',
      onCallTimings,
    })

    const reply = await fetch(`${p.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'aipg-local', stream: true, messages: [] }),
    })
    await expect(reply.text()).rejects.toThrow()
    expect(onCallTimings).not.toHaveBeenCalled()
  })
})

describe('the output cap', () => {
  const target = { baseUrl: () => 'http://x', model: 'm', contextWindow: 131072 }
  const body = { model: 'hermes', messages: [{ role: 'user', content: 'hi' }] }

  it('caps a request that names no limit, so a looping model cannot run to n_ctx', () => {
    expect(rewriteCompletionBody(body, { ...target, maxOutputTokens: 32768 }).max_tokens).toBe(
      32768,
    )
  })

  it("keeps Hermes' own limit, and adds none without a cap", () => {
    const capped = { ...body, max_completion_tokens: 2000 }
    const rewritten = rewriteCompletionBody(capped, { ...target, maxOutputTokens: 32768 })
    expect(rewritten.max_completion_tokens).toBe(2000)
    expect(rewritten.max_tokens).toBeUndefined()
    expect(rewriteCompletionBody(body, target).max_tokens).toBeUndefined()
  })
})

describe('the thinking switch', () => {
  const target = {
    baseUrl: () => 'http://x',
    model: 'm',
    samplingParams: { chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'low' } },
  }
  const body = { model: 'hermes', messages: [{ role: 'user', content: 'hi' }] }

  it("follows the Session's thinking switch on a turn", () => {
    expect(rewriteCompletionBody(body, target).chat_template_kwargs).toEqual({
      enable_thinking: true,
      reasoning_effort: 'low',
    })
  })

  it('stays off for a request Hermes sends without reasoning, such as a session title', () => {
    const title = { ...body, reasoning_effort: 'none' }
    expect(rewriteCompletionBody(title, target).chat_template_kwargs).toEqual({
      enable_thinking: false,
      reasoning_effort: 'low',
    })
  })

  it("drops Hermes' own effort for a local model, which takes the model's from its kwargs", () => {
    const local = { ...target, local: true }
    const turn = rewriteCompletionBody({ ...body, reasoning_effort: 'medium' }, local)
    expect(turn).not.toHaveProperty('reasoning_effort')
    expect(turn.chat_template_kwargs).toEqual({ enable_thinking: true, reasoning_effort: 'low' })
    const title = rewriteCompletionBody({ ...body, reasoning_effort: 'none' }, local)
    expect(title).not.toHaveProperty('reasoning_effort')
    expect(title.chat_template_kwargs).toMatchObject({ enable_thinking: false })
  })

  it('passes it through to a cloud model', () => {
    const rewritten = rewriteCompletionBody({ ...body, reasoning_effort: 'medium' }, target)
    expect(rewritten.reasoning_effort).toBe('medium')
  })
})
