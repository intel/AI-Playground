import { describe, it, expect, vi, beforeEach } from 'vitest'

const sent: Array<{ channel: string; payload: { requestId: string } }> = []
const win = {
  isDestroyed: () => false,
  webContents: {
    isDestroyed: () => false,
    send: (channel: string, payload: { requestId: string }) => sent.push({ channel, payload }),
  },
}
let currentWindow: typeof win | null = win

vi.mock('../../kernel/kernelBus', () => ({
  getKernelEventWindow: () => currentWindow,
}))

const {
  askRenderer,
  handleChatAnswer,
  rejectAllChatAsks,
  resetChatAskForTest,
  chatAsksPending,
  isDeclinedDownload,
} = await import('../../chat/chatAsk')
const { addRemotePeer, HELD_PUSH_MS, noteWorkOwner, resetRendererSinksForTest } =
  await import('../../kernel/rendererSinks')

function lastRequestId(): string {
  return sent[sent.length - 1].payload.requestId
}

describe('chatAsk', () => {
  beforeEach(() => {
    sent.length = 0
    currentWindow = win
    resetChatAskForTest()
    resetRendererSinksForTest()
  })

  it('resolves with the renderer answer and reports phases along the way', async () => {
    const phases: string[] = []
    const answer = askRenderer<{ text: string }>(
      { kind: 'speech-transcribe', audioBase64: 'QQ==' },
      { onPhase: (phase) => phases.push(phase) },
    )
    expect(sent[0].channel).toBe('chat:ask')

    handleChatAnswer({ requestId: lastRequestId(), progress: true, phase: 'generating' })
    handleChatAnswer({ requestId: lastRequestId(), result: { text: 'hello' } })

    await expect(answer).resolves.toEqual({ text: 'hello' })
    expect(phases).toEqual(['generating'])
    expect(chatAsksPending()).toBe(0)
  })

  it('names the asking turn, so a remote kernel asks the renderer that started it', () => {
    void askRenderer(
      { kind: 'speech-transcribe', audioBase64: 'QQ==' },
      { conversationKey: 'session-a' },
    )
    expect(sent[0].payload).toMatchObject({ conversationKey: 'session-a' })
  })

  it('keeps a declined model download apart from a failure', async () => {
    const declined = askRenderer({ kind: 'speech-transcribe', audioBase64: 'QQ==' })
    handleChatAnswer({ requestId: lastRequestId(), error: 'download cancelled', declined: true })
    const failed = askRenderer({ kind: 'speech-transcribe', audioBase64: 'QQ==' })
    handleChatAnswer({ requestId: lastRequestId(), error: 'disk full' })

    const declinedError = await declined.catch((error: unknown) => error)
    const failedError = await failed.catch((error: unknown) => error)

    expect(isDeclinedDownload(declinedError)).toBe(true)
    expect(isDeclinedDownload(failedError)).toBe(false)
    expect((failedError as Error).message).toBe('disk full')
  })

  it('settles a question when the turn it belongs to is cancelled', async () => {
    const controller = new AbortController()
    const answer = askRenderer<{ text: string }>(
      { kind: 'speech-transcribe', audioBase64: 'QQ==' },
      { abortSignal: controller.signal },
    )

    controller.abort()

    await expect(answer).rejects.toThrow(/cancelled/i)
    expect(chatAsksPending()).toBe(0)
    // The window may still answer; it must find nobody.
    expect(() => handleChatAnswer({ requestId: lastRequestId(), result: true })).not.toThrow()
  })

  it('refuses before sending when the turn is already cancelled', async () => {
    await expect(
      askRenderer(
        { kind: 'speech-transcribe', audioBase64: 'QQ==' },
        {
          abortSignal: AbortSignal.abort(),
        },
      ),
    ).rejects.toThrow(/cancelled/i)
    expect(sent).toHaveLength(0)
  })

  it('fails the tool rather than hanging when there is no window to ask', async () => {
    currentWindow = null
    await expect(askRenderer({ kind: 'speech-transcribe', audioBase64: 'QQ==' })).rejects.toThrow(
      /No renderer window/,
    )
  })

  it('rejects everything outstanding when the renderer goes away', async () => {
    const first = askRenderer({ kind: 'speech-transcribe', audioBase64: 'QQ==' })
    const second = askRenderer({ kind: 'speech-transcribe', audioBase64: 'Qg==' })

    rejectAllChatAsks('window closed')

    await expect(first).rejects.toThrow('window closed')
    await expect(second).rejects.toThrow('window closed')
    expect(chatAsksPending()).toBe(0)
  })

  it("leaves a remote renderer's questions open when the window's page is gone", async () => {
    addRemotePeer({ id: 'peer-1', push: () => {} })
    noteWorkOwner(['thin-client-turn'], 'peer-1')
    const windowAsk = askRenderer(
      { kind: 'speech-transcribe', audioBase64: 'QQ==' },
      { conversationKey: 'window-turn' },
    )
    void askRenderer(
      { kind: 'speech-transcribe', audioBase64: 'QQ==' },
      { conversationKey: 'thin-client-turn' },
    )

    rejectAllChatAsks('The app window crashed')

    await expect(windowAsk).rejects.toThrow('The app window crashed')
    expect(chatAsksPending()).toBe(1)
  })

  it("settles a gone client's question the window took over when the window's page is gone", async () => {
    vi.useFakeTimers()
    try {
      const removePeer = addRemotePeer({ id: 'peer-1', push: () => {} })
      noteWorkOwner(['thin-client-turn'], 'peer-1')
      removePeer()
      const ask = askRenderer(
        { kind: 'speech-transcribe', audioBase64: 'QQ==' },
        { conversationKey: 'thin-client-turn' },
      )
      vi.advanceTimersByTime(HELD_PUSH_MS)

      rejectAllChatAsks('The app window crashed')

      await expect(ask).rejects.toThrow('The app window crashed')
      expect(chatAsksPending()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
