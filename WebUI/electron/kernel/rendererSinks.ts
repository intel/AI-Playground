import type { WebContents } from 'electron'
import { pushRoute, pushWorkKeys } from '@/types/ipcRouting'

/** A remote-kernel client's renderer, reached over its event stream. */
export type RemotePeer = {
  id: string
  push: (channel: string, payload: unknown) => void
}

export type RendererActor = 'window' | string

type HeldPush = { sender: WebContents; channel: string; payload: unknown }

/** How long a disconnected peer's driver pushes wait for it before the window takes them. */
export const HELD_PUSH_MS = 30_000
const MAX_WORK_OWNERS = 2000

const peers = new Map<string, RemotePeer>()
const workOwners = new Map<string, RendererActor>()
const held = new Map<string, { pushes: HeldPush[]; timer: ReturnType<typeof setTimeout> }>()

export function addRemotePeer(peer: RemotePeer): () => void {
  peers.set(peer.id, peer)
  const waiting = held.get(peer.id)
  if (waiting) {
    held.delete(peer.id)
    clearTimeout(waiting.timer)
    for (const { channel, payload } of waiting.pushes) peer.push(channel, payload)
  }
  return () => {
    if (peers.get(peer.id) !== peer) return
    peers.delete(peer.id)
  }
}

export function remotePeerCount(): number {
  return peers.size
}

/** Records who started the turns or runs these ids name; their driver pushes go there. */
export function noteWorkOwner(keys: readonly string[], actor: RendererActor): void {
  for (const key of keys) {
    workOwners.delete(key)
    workOwners.set(key, actor)
  }
  while (workOwners.size > MAX_WORK_OWNERS) {
    workOwners.delete(workOwners.keys().next().value as string)
  }
}

export function workOwner(key: string): RendererActor | undefined {
  return workOwners.get(key)
}

/** Another renderer started this work and is still connected; the window always is. */
export function startedByOtherRenderer(key: string, viewer: RendererActor): boolean {
  const owner = workOwners.get(key)
  if (!owner || owner === viewer) return false
  return owner === 'window' || peers.has(owner)
}

/** A revoked device's work falls to the window now, held pushes included. */
export function forgetRemotePeer(id: string): void {
  for (const [key, actor] of workOwners) if (actor === id) workOwners.set(key, 'window')
  releaseHeld(id)
}

function releaseHeld(id: string): void {
  const waiting = held.get(id)
  if (!waiting) return
  held.delete(id)
  clearTimeout(waiting.timer)
  for (const { sender, channel, payload } of waiting.pushes) {
    if (!sender.isDestroyed()) sender.send(channel, payload)
  }
}

function hold(id: string, push: HeldPush): void {
  const waiting = held.get(id)
  if (waiting) {
    waiting.pushes.push(push)
    return
  }
  held.set(id, { pushes: [push], timer: setTimeout(() => releaseHeld(id), HELD_PUSH_MS) })
}

function ownerOfKeys(keys: readonly (string | undefined)[]): RendererActor {
  for (const key of keys) {
    const owner = key ? workOwners.get(key) : undefined
    if (owner) return owner
  }
  return 'window'
}

function ownerOf(channel: string, payload: unknown): RendererActor {
  return ownerOfKeys(pushWorkKeys(channel, payload))
}

/** A remote renderer drives the work these ids name, so it outlives the window's page. */
export function drivenByRemotePeer(keys: readonly (string | undefined)[]): boolean {
  return ownerOfKeys(keys) !== 'window'
}

/** Deliver a push to this app's window and, per its route, to connected remote renderers. */
export function deliverPush(sender: WebContents, channel: string, payload: unknown): void {
  const route = pushRoute(channel)
  if (route === 'driver') {
    const owner = ownerOf(channel, payload)
    const peer = owner === 'window' ? undefined : peers.get(owner)
    if (owner === 'window') sender.send(channel, payload)
    else if (peer) peer.push(channel, payload)
    else hold(owner, { sender, channel, payload })
    return
  }
  if (peers.size === 0 || route === 'local') {
    sender.send(channel, payload)
    return
  }
  if (!sender.isDestroyed()) sender.send(channel, payload)
  for (const peer of peers.values()) peer.push(channel, payload)
}

export function resetRendererSinksForTest(): void {
  peers.clear()
  workOwners.clear()
  for (const waiting of held.values()) clearTimeout(waiting.timer)
  held.clear()
}
