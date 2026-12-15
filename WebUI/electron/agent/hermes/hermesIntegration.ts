import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  hermesDashboardError,
  type HermesBackendService,
} from '../../adapters/backends/hermesBackendService.ts'
import { cloudProviderKey } from '../../adapters/cloudUpstream.ts'
import { resolveModels } from '../../adapters/remoteUpdates.ts'
import { ensureChatBackendReady } from '../../chat/chatReadiness.ts'
import { emitHermesDashboard, emitHermesModelPicked } from '../../kernel/kernelBus.ts'
import { finishTextRequest, submitTextRequest } from '../../kernel/orchestrator.ts'
import { appShutdown } from '../../kernel/shutdown.ts'
import { readPreferenceSection } from '../../persist/preferencesFile.ts'
import { appLoggerInstance } from '../../observability/logger.ts'
import type { HermesDashboardPhase, HermesIdleTargetRequest } from '@/types/agentIpc'
import { startHermesLlmProxy, type HermesLlmProxy } from './hermesLlmProxy.ts'
import { startAipgMcpServer, type AipgMcpServer } from './aipgMcpServer.ts'
import { storedAttachmentsFolder } from '../piSessionLifecycle.ts'
import { aipgToolsFor, withoutSwitchedOffMedia } from './hermesAipgTools.ts'
import { ownedMediaSource } from '../capabilities/mediaTurnSource.ts'
import { onGeneratedMedia } from '../generatedMedia.ts'
import { agentTurns } from '../piAgentState.ts'
import { onWorkspaceRenamed } from '../../session/workspaceRenames.ts'
import {
  recordDashboardMedia,
  recordDashboardToolResult,
  setDashboardToolNames,
} from './hermesDashboardResults.ts'
import {
  cloudHermesModelIds,
  cloudProviderIdOf,
  cloudProviderLabels,
  localHermesModelIds,
  type DownloadedModels,
} from './hermesModelCatalog.ts'
import { parseHermesModelId } from './hermesModelId.ts'
import { hermesProxyTarget } from './hermesProxyTarget.ts'
import { mirrorHermesSession, recentHermesSessions } from './hermesSessionMirror.ts'

export type HermesIntegration = { proxy: HermesLlmProxy; mcp: AipgMcpServer }

const LOG_SOURCE = 'hermes-agent'
const MIRROR_POLL_MS = 3000

let service: HermesBackendService | null = null
let integration: Promise<HermesIntegration> | null = null
let downloadedModels: (() => DownloadedModels) | null = null

const newKey = () => randomBytes(32).toString('hex')

/** Main's model scans, wired once the paths manager exists. */
export function setHermesModelSource(source: () => DownloadedModels): void {
  downloadedModels = source
}

const readCloudMode = () => readPreferenceSection('cloudMode').catch(() => null)

async function listHermesModels(): Promise<string[]> {
  const local = downloadedModels
    ? localHermesModelIds(await resolveModels(), downloadedModels())
    : []
  const cloud = cloudHermesModelIds(await readCloudMode(), (id) => Boolean(cloudProviderKey(id)))
  return [...local, ...cloud]
}

/** How Hermes' model list names a cloud provider; see `cloudProviderLabels`. */
export async function hermesCloudProviderLabel(
  modelConfig: HermesIdleTargetRequest['modelConfig'],
): Promise<string | undefined> {
  if (modelConfig.source !== 'cloud') return undefined
  return cloudProviderLabels(await readCloudMode()).get(modelConfig.providerId)
}

async function emitPick(id: string): Promise<void> {
  const choice = parseHermesModelId(id)
  if (!choice) {
    appLoggerInstance.info(`Hermes picked ${id}, which AIPG cannot serve`, LOG_SOURCE)
    return
  }
  if (choice.backend !== 'cloud') {
    emitHermesModelPicked(choice)
    return
  }
  const providerId = cloudProviderIdOf(await readCloudMode(), choice.providerId)
  if (providerId) emitHermesModelPicked({ ...choice, providerId })
}

/** Both loopback servers Hermes calls back into, started once per app run on first use. */
export function hermesIntegration(): Promise<HermesIntegration> {
  integration ??= (async () => {
    const [proxy, mcp] = await Promise.all([
      startHermesLlmProxy(newKey(), { listModels: listHermesModels }),
      startAipgMcpServer(newKey()),
    ])
    appShutdown.register({
      name: 'hermes integration servers',
      run: async () => {
        stopMirrorPoll()
        await Promise.all([proxy.close(), mcp.close()])
      },
    })
    return { proxy, mcp }
  })()
  return integration
}

// ── Turns typed in the dashboard: mirrored into their AIPG Session while it runs ──

let mirrorPoll: ReturnType<typeof setInterval> | null = null
let polling = false
const seenStamps = new Map<string, string>()

async function pollMirror(): Promise<void> {
  if (polling) return
  polling = true
  try {
    const access = service?.dashboardAccess()
    if (!access) return
    for (const session of await recentHermesSessions(access)) {
      if (seenStamps.get(session.id) === session.stamp) continue
      seenStamps.set(session.id, session.stamp)
      await mirrorHermesSession(session.rootId ?? session.id, access)
    }
  } finally {
    polling = false
  }
}

function startMirrorPoll(): void {
  if (mirrorPoll) return
  mirrorPoll = setInterval(() => void pollMirror(), MIRROR_POLL_MS)
  void pollMirror()
}

function stopMirrorPoll(): void {
  if (mirrorPoll) clearInterval(mirrorPoll)
  mirrorPoll = null
  seenStamps.clear()
}

export function wireHermesService(next: HermesBackendService): void {
  service = next
  next.setIntegrationProvider(async () => {
    const { proxy, mcp } = await hermesIntegration()
    return { llm: { url: proxy.url, key: proxy.key }, mcp: { url: mcp.url, key: mcp.key } }
  })
  next.setDashboardHooks({
    onModelPicked: (id) => void emitPick(id),
    onDashboardRunning: (running) => {
      if (running) {
        startMirrorPoll()
        return
      }
      stopMirrorPoll()
      if (!opening) emitHermesDashboard({ status: 'idle' })
    },
  })
}

onWorkspaceRenamed((from, to) => service?.followWorkspaceRename(from, to))

export function hermesService(): HermesBackendService | null {
  return service
}

let opening: Promise<void> | null = null
let openingFor: string | undefined

/**
 * Opens the dashboard in the browser once it is up. Clicks while it starts share that one start
 * and one browser tab, on the Session asked for last.
 */
export function openHermesDashboard(
  harnessSessionId: string | undefined,
  openUrl: (url: string) => Promise<void>,
): Promise<void> {
  openingFor = harnessSessionId
  opening ??= (async () => {
    try {
      const url = await hermesDashboardUrl(
        () => openingFor,
        (phase) => emitHermesDashboard({ status: 'starting', phase }),
      )
      emitHermesDashboard({ status: 'ready' })
      await openUrl(url)
    } catch (error) {
      emitHermesDashboard({ status: service?.dashboardIsRunning() ? 'ready' : 'idle' })
      throw error
    }
  })().finally(() => {
    opening = null
  })
  return opening
}

/**
 * The dashboard, on the chat of the given Harness Session when Hermes has it: its chat tab
 * otherwise continues whichever session it last had, not the one the user is looking at.
 */
async function hermesDashboardUrl(
  harnessSessionId: () => string | undefined,
  onPhase: (phase: HermesDashboardPhase) => void,
): Promise<string> {
  if (!service) throw hermesDashboardError('not-installed', 'Hermes Agent is not available')
  const url = await service.ensureDashboard(onPhase)
  for (;;) {
    const sessionId = harnessSessionId()
    const access = service.dashboardAccess()
    if (!sessionId || !access) return url
    const known = await fetch(`${url}/api/sessions/${encodeURIComponent(sessionId)}`, {
      headers: access.headers,
      signal: AbortSignal.timeout(5000),
    })
      .then((response) => response.ok)
      .catch(() => false)
    if (harnessSessionId() !== sessionId) continue
    return known ? `${url}/chat?resume=${encodeURIComponent(sessionId)}` : url
  }
}

// ── The open Hermes Session's model, for the dashboard's own chats ──

/** Holds the GPU and loads the model for one dashboard request, as a turn would. */
async function admitDashboardRequest(
  request: HermesIdleTargetRequest,
  readiness: NonNullable<HermesIdleTargetRequest['readiness']>,
  signal: AbortSignal,
): Promise<() => void> {
  const runId = `hermes-dashboard-${randomUUID()}`
  await submitTextRequest(
    { runId, conversationKey: request.sessionId, needsGpu: true, work: 'agent' },
    signal,
  )
  try {
    await ensureChatBackendReady(readiness, {
      abortSignal: signal,
      skipGpuAdmission: true,
      conversationKey: request.sessionId,
    })
  } catch (error) {
    finishTextRequest(runId)
    throw error
  }
  return () => finishTextRequest(runId)
}

let idleTools: {
  sessionId: string
  workspaceDir: string
  abort: AbortController
  stopMedia: () => void
} | null = null
let idleToolsBuild = 0

/** Media saved into the workspace while no AIPG turn runs there is the dashboard turn's. */
function collectDashboardMedia(sessionId: string, workspaceDir: string): () => void {
  return onGeneratedMedia((savedIn, relativePaths, sessionCopies) => {
    if (agentTurns.has(sessionId) || path.resolve(savedIn) !== workspaceDir) return
    const saved =
      sessionCopies.length > 0
        ? sessionCopies
        : relativePaths.map((relativePath) => path.resolve(workspaceDir, relativePath))
    recordDashboardMedia(sessionId, saved)
  })
}

/** The Session's AIPG tools, as its next turn would get them; media they make lands in its folder. */
async function serveIdleTools(mcp: AipgMcpServer, request: HermesIdleTargetRequest | null) {
  const build = (idleToolsBuild += 1)
  const retire = (previous: typeof idleTools) => {
    previous?.abort.abort()
    previous?.stopMedia()
  }
  const clear = () => {
    retire(idleTools)
    idleTools = null
    mcp.setIdleTurn(null)
  }
  if (!request || !fs.existsSync(request.workspaceDir)) {
    clear()
    return
  }
  try {
    const workspaceDir = fs.realpathSync(path.resolve(request.workspaceDir))
    // A settings change keeps the old tools listed while the new ones build: clearing first tells
    // Hermes there are none. Another Session's or folder's tools must not serve that gap.
    if (
      idleTools &&
      (idleTools.sessionId !== request.sessionId || idleTools.workspaceDir !== workspaceDir)
    ) {
      clear()
    }
    const attachments = await storedAttachmentsFolder(request, workspaceDir)
    const config = withoutSwitchedOffMedia(request)
    const { tools } = await aipgToolsFor(
      config,
      workspaceDir,
      attachments,
      ownedMediaSource(config),
    )
    if (build !== idleToolsBuild) return
    const { sessionId } = request
    setDashboardToolNames(
      sessionId,
      tools.map((tool) => tool.name),
    )
    const abort = new AbortController()
    const previous = idleTools
    idleTools = {
      sessionId,
      workspaceDir,
      abort,
      stopMedia: collectDashboardMedia(sessionId, workspaceDir),
    }
    mcp.setIdleTurn({
      tools,
      workspaceDir,
      signal: abort.signal,
      onResult: (toolName, result) => recordDashboardToolResult(sessionId, toolName, result),
    })
    retire(previous)
  } catch (error) {
    appLoggerInstance.warn(`Hermes dashboard tools unavailable: ${error}`, LOG_SOURCE)
    if (build === idleToolsBuild) clear()
  }
}

export async function setHermesIdleTarget(request: HermesIdleTargetRequest | null): Promise<void> {
  if (!service) return
  const { proxy, mcp } = await hermesIntegration()
  void serveIdleTools(mcp, request)
  if (!request) {
    proxy.setIdleTarget(null)
    return
  }
  const target = hermesProxyTarget(
    request.modelConfig,
    request.readiness?.llmModelName,
    {},
    await hermesCloudProviderLabel(request.modelConfig),
  )
  const readiness = request.readiness
  proxy.setIdleTarget({
    ...target,
    ...(readiness
      ? { prepare: (signal) => admitDashboardRequest(request, readiness, signal) }
      : {}),
  })
  if (target.id) await service.showModel(target.id)
}
