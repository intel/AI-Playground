// One Hermes turn at a time: the gateway has one working folder, and the LLM proxy and the MCP
// server serve one turn. Taken before the Turn Queue, whose place a paused turn gives up and takes
// back: a turn holding that place while it waited here would leave the paused one stuck behind it.

type Waiter = { grant: () => void }

let held = false
const waiting: Waiter[] = []

function next(): void {
  const waiter = waiting.shift()
  if (waiter) waiter.grant()
  else held = false
}

/** Waits for the gateway and resolves with its release; rejects when `signal` aborts first. */
export function takeHermesGateway(signal?: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Turn cancelled.'))
      return
    }
    let released = false
    const release = () => {
      if (released) return
      released = true
      next()
    }
    if (!held) {
      held = true
      resolve(release)
      return
    }
    const onAbort = () => {
      const index = waiting.indexOf(waiter)
      if (index !== -1) waiting.splice(index, 1)
      reject(new Error('Turn cancelled.'))
    }
    const waiter: Waiter = {
      grant: () => {
        signal?.removeEventListener('abort', onAbort)
        resolve(release)
      },
    }
    waiting.push(waiter)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
