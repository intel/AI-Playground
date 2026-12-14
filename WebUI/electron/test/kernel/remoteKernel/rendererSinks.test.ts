import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import {
  addRemotePeer,
  deliverPush,
  drivenByRemotePeer,
  forgetRemotePeer,
  HELD_PUSH_MS,
  noteWorkOwner,
  resetRendererSinksForTest,
} from '../../../kernel/rendererSinks'

function windowSender() {
  const send = vi.fn()
  return { send, sender: { send, isDestroyed: () => false } as unknown as WebContents }
}

function peer(id: string) {
  const push = vi.fn()
  return { push, remove: addRemotePeer({ id, push }) }
}

beforeEach(() => resetRendererSinksForTest())

describe('renderer sinks', () => {
  it('sends straight to the window while no remote renderer is connected', () => {
    const { send, sender } = windowSender()
    deliverPush(sender, 'permissions:prompt', { requestId: 'r1' })
    expect(send).toHaveBeenCalledWith('permissions:prompt', { requestId: 'r1' })
  })

  it('broadcasts prompts to the window and every peer', () => {
    const { send, sender } = windowSender()
    const a = peer('a')
    const b = peer('b')
    deliverPush(sender, 'permissions:prompt', { requestId: 'r1' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(a.push).toHaveBeenCalledWith('permissions:prompt', { requestId: 'r1' })
    expect(b.push).toHaveBeenCalledWith('permissions:prompt', { requestId: 'r1' })
  })

  it('keeps local pushes on the window', () => {
    const { send, sender } = windowSender()
    const a = peer('a')
    deliverPush(sender, 'lifecycle:askClose', { requestId: 'c1' } as never)
    expect(send).toHaveBeenCalledTimes(1)
    expect(a.push).not.toHaveBeenCalled()
  })

  it('runs work-executing pushes only on the renderer that started their turn', () => {
    const { send, sender } = windowSender()
    const a = peer('a')
    noteWorkOwner(['session-a'], 'a')
    deliverPush(sender, 'agentMode:executeTool', { requestId: 't1', sessionId: 'session-a' })
    expect(a.push).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()

    deliverPush(sender, 'chat:ask', { requestId: 'q1' } as never)
    expect(send).toHaveBeenCalledTimes(1)
    expect(a.push).toHaveBeenCalledTimes(1)
  })

  it("keeps a peer's turn on that peer after the window starts another one", () => {
    const { send, sender } = windowSender()
    const a = peer('a')
    noteWorkOwner(['session-a'], 'a')
    noteWorkOwner(['session-b'], 'window')
    deliverPush(sender, 'agentMode:executeTool', { requestId: 't1', sessionId: 'session-a' })
    deliverPush(sender, 'chat:ask', {
      kind: 'speech-transcribe',
      audioBase64: '',
      requestId: 'q1',
      conversationKey: 'session-a',
    })
    deliverPush(sender, 'artifact:request', {
      kind: 'artifact-check-models',
      requiredModels: [],
      requestId: 'm1',
      runId: 'run-9',
      conversationKey: 'session-a',
    })
    expect(a.push).toHaveBeenCalledTimes(3)
    deliverPush(sender, 'agentMode:executeTool', { requestId: 't2', sessionId: 'session-b' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(a.push).toHaveBeenCalledTimes(3)
  })

  it('routes a panel run by its run id', () => {
    const { send, sender } = windowSender()
    const a = peer('a')
    noteWorkOwner(['run-1'], 'a')
    deliverPush(sender, 'artifact:request', {
      kind: 'artifact-check-models',
      requiredModels: [],
      requestId: 'm1',
      runId: 'run-1',
    })
    expect(a.push).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  describe('a disconnected peer', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('gets its pushes when it reconnects', () => {
      const { send, sender } = windowSender()
      const a = peer('a')
      noteWorkOwner(['session-a'], 'a')
      a.remove()
      deliverPush(sender, 'agentMode:executeTool', { requestId: 't1', sessionId: 'session-a' })
      vi.advanceTimersByTime(HELD_PUSH_MS - 1000)
      expect(send).not.toHaveBeenCalled()
      const back = peer('a')
      expect(back.push).toHaveBeenCalledWith(
        'agentMode:executeTool',
        expect.objectContaining({ requestId: 't1' }),
      )
      vi.advanceTimersByTime(HELD_PUSH_MS)
      expect(send).not.toHaveBeenCalled()
    })

    it('hands its pushes to the window when it stays away', () => {
      const { send, sender } = windowSender()
      const a = peer('a')
      noteWorkOwner(['session-a'], 'a')
      a.remove()
      deliverPush(sender, 'artifact:request', {
        kind: 'artifact-check-models',
        requiredModels: [],
        requestId: 'm1',
        conversationKey: 'session-a',
      })
      vi.advanceTimersByTime(HELD_PUSH_MS)
      expect(send).toHaveBeenCalledTimes(1)
      expect(peer('a').push).not.toHaveBeenCalled()
    })

    it('hands a revoked device its work back to the window at once', () => {
      const { send, sender } = windowSender()
      const a = peer('a')
      noteWorkOwner(['session-a'], 'a')
      a.remove()
      deliverPush(sender, 'agentMode:executeTool', { requestId: 't1', sessionId: 'session-a' })
      forgetRemotePeer('a')
      expect(send).toHaveBeenCalledTimes(1)
      deliverPush(sender, 'agentMode:executeTool', { requestId: 't2', sessionId: 'session-a' })
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('keeps its work its own while it can still come back for it', () => {
      const a = peer('a')
      noteWorkOwner(['session-a'], 'a')
      expect(drivenByRemotePeer(['session-a'])).toBe(true)
      a.remove()
      vi.advanceTimersByTime(HELD_PUSH_MS - 1000)
      expect(drivenByRemotePeer(['session-a'])).toBe(true)
    })

    it('leaves its work to the window once its pushes went there', () => {
      const { send, sender } = windowSender()
      const a = peer('a')
      noteWorkOwner(['session-a'], 'a')
      a.remove()
      deliverPush(sender, 'agentMode:executeTool', { requestId: 't1', sessionId: 'session-a' })
      vi.advanceTimersByTime(HELD_PUSH_MS)
      expect(send).toHaveBeenCalledTimes(1)
      expect(drivenByRemotePeer(['session-a'])).toBe(false)
    })

    it('leaves a revoked device no work at all', () => {
      const a = peer('a')
      noteWorkOwner(['session-a'], 'a')
      a.remove()
      forgetRemotePeer('a')
      expect(drivenByRemotePeer(['session-a'])).toBe(false)
    })
  })
})
