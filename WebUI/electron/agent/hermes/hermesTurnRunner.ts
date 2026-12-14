import fs from 'node:fs'
import path from 'node:path'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { appLoggerInstance } from '../../observability/logger.ts'
import {
  beginAgentTurnSnapshot,
  emitActivity,
  emitAgentChunk,
  emitAgentTurnDone,
  emitAgentTurnState,
} from '../../kernel/kernelBus.ts'
import {
  finishTextRequest,
  submitTextRequest,
  turnQueueHolder,
  type TurnPause,
} from '../../kernel/orchestrator.ts'
import { ensureChatBackendReady, setTurnChatBackendLoad } from '../../chat/chatReadiness.ts'
import { agentTurns, type AgentTurn } from '../piAgentState.ts'
import { storedAttachmentsFolder } from '../piSessionLifecycle.ts'
import type { SkillSource } from '../piCustomTools.ts'
import { downloadedMissingReadinessModels } from '../agentModelConsent.ts'
import { reportAgentTurnEnd, type AgentTurnEnd } from '../agentTurnOutcome.ts'
import { agentTurnTitle, trackAgentTurnInSession } from '../../session/sessionAgentTurns.ts'
import { turnWorkspaceDir } from '../../session/sessionWorkspace.ts'
import { agentWorkspaceOverride } from '../turnFolders.ts'
import {
  holdMediaSpecialist,
  mediaSpecialistSetup,
  releaseMediaSpecialist,
} from '../capabilities/mediaSpecialistCatalog.ts'
import { turnMediaSource } from '../capabilities/mediaTurnSource.ts'
import { holdDirectMediaTurn, releaseDirectMediaTurn } from '../capabilities/directMediaTurn.ts'
import {
  claimSessionTurn,
  releaseSessionTurn,
  SESSION_BUSY_MESSAGE,
} from '../../session/sessionTurns.ts'
import { HERMES_MIN_CONTEXT } from '../../adapters/backends/hermesConfig.ts'
import type { AgentModeTurnConfig } from '@/types/agentIpc'
import { hermesFileTools } from '@/lib/agentHarness'
import type { IpcMutationResult } from '@/types/ipcChannels'
import {
  hermesCloudProviderLabel,
  hermesIntegration,
  hermesService,
  type HermesIntegration,
} from './hermesIntegration.ts'
import { hermesRunInput } from './hermesRunInput.ts'
import { hermesInstructions } from './hermesInstructions.ts'
import { aipgToolsFor } from './hermesAipgTools.ts'
import type { CompletionUsage } from './hermesLlmProxy.ts'
import { hermesContextWindow, hermesProxyTarget } from './hermesProxyTarget.ts'
import { markHermesSessionMirrored } from './hermesSessionMirror.ts'
import { agentTurnSummary, writeTurnSummary } from '../turnSummary.ts'
import {
  createHermesStreamTranslator,
  readSseEvents,
  type HermesRunEvent,
} from './hermesStreamTranslate.ts'

const LOG_SOURCE = 'hermes-agent'
const logger = appLoggerInstance

async function hermesFetch(baseUrl: string, key: string, route: string, init: RequestInit = {}) {
  return fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
}

export async function startHermesTurn(
  turnId: string,
  prompt: string,
  config: AgentModeTurnConfig,
): Promise<IpcMutationResult> {
  const { sessionId } = config
  if (agentTurns.has(sessionId)) {
    return { success: false, error: 'This session already has a turn in flight.' }
  }
  const service = hermesService()
  if (!service || !(await service.serviceIsSetUp())) {
    return {
      success: false,
      error: 'Hermes Agent is not installed. Install it from the setup wizard.',
    }
  }
  if (config.modelConfig.source === 'local' && !config.modelConfig.backend) {
    return { success: false, error: 'Pick a local backend and model in the Inferencing tab.' }
  }
  const modelConfig = config.modelConfig
  const sessionRef = config.sessionRef
  if (
    sessionRef &&
    !claimSessionTurn(sessionRef, {
      turnId,
      kind: 'agent',
      presetName: config.presetName,
      harnessSessionId: sessionId,
      harness: 'hermes',
    })
  ) {
    return { success: false, error: SESSION_BUSY_MESSAGE }
  }

  const startedAt = new Date()
  const abortController = new AbortController()
  const turn: AgentTurn = { sessionId, turnId, abort: abortController, live: null }
  agentTurns.set(sessionId, turn)
  const taskRun = config.taskRun
    ? { taskName: config.taskRun.taskName, input: config.taskRun.input }
    : undefined
  if (sessionRef && !agentWorkspaceOverride(config)) {
    const workspaceDir = await turnWorkspaceDir(
      sessionRef,
      config.workspaceDir,
      agentTurnTitle({ presetName: config.presetName ?? '', prompt, taskRun }),
    ).catch(() => config.workspaceDir)
    config = { ...config, workspaceDir }
  }
  beginAgentTurnSnapshot(sessionId, turnId)
  emitAgentTurnState(sessionId, turnId, 'queued')
  const inSession = sessionRef
    ? trackAgentTurnInSession({
        sessionRef,
        presetName: config.presetName ?? '',
        workspaceDir: config.workspaceDir,
        prompt,
        harnessSessionId: sessionId,
        harness: 'hermes',
        turnId,
        ...(taskRun ? { taskRun } : {}),
      })
    : null

  const aipgResults = new Map<string, unknown[]>()
  let aipgTools: ToolDefinition[] = []
  let aipgSkills: SkillSource[] = []
  let carriedCapabilities: string[] | undefined
  const translator = createHermesStreamTranslator({
    emit: (chunk) => emitAgentChunk(sessionId, turnId, chunk),
    model: config.readiness?.llmModelName ?? modelConfig.model,
    turnId,
    get aipgToolNames() {
      return aipgTools.map((tool) => tool.name)
    },
    takeAipgResult: (toolName) => aipgResults.get(toolName)?.shift(),
    onApprovalRequest: (event) => void denyApproval(event),
  })

  let runId: string | undefined
  let gateway: { baseUrl: string; key: string } | undefined
  const denyApproval = async (event: HermesRunEvent) => {
    const command = typeof event.command === 'string' ? event.command : 'a command'
    translator.notice(
      `Hermes asked for approval to run ${command}. AI Playground cannot answer approvals yet, ` +
        'so it was denied; run it from the Hermes dashboard instead.',
    )
    if (!gateway || !runId) return
    await hermesFetch(gateway.baseUrl, gateway.key, `/v1/runs/${runId}/approval`, {
      method: 'POST',
      body: JSON.stringify({ choice: 'deny', request_id: event.request_id }),
    }).catch(() => undefined)
  }

  const ready = async () => {
    if (!config.readiness) return
    setTurnChatBackendLoad(config.readiness)
    await ensureChatBackendReady(config.readiness, {
      abortSignal: abortController.signal,
      skipGpuAdmission: true,
      conversationKey: sessionId,
    })
  }
  const pause: TurnPause = {
    onUserWait: (waiting, reason) =>
      emitAgentTurnState(sessionId, turnId, waiting ? 'paused' : 'running', reason),
    onRequeued: () => emitAgentTurnState(sessionId, turnId, 'queued'),
    onHolding: () => emitAgentTurnState(sessionId, turnId, 'running'),
    readyAgain: async () => {
      emitAgentTurnState(sessionId, turnId, 'running')
      await ready()
    },
  }

  let failedWith: string | undefined
  let reply: string | undefined
  let started = false
  let integration: HermesIntegration | undefined
  try {
    integration = await hermesIntegration()
    const { proxy, mcp } = integration
    await submitTextRequest(
      {
        runId: turnId,
        conversationKey: sessionId,
        needsGpu: Boolean(config.readiness),
        joinsTurnQueue: true,
        work: 'agent',
        pause,
      },
      abortController.signal,
    )
    emitAgentTurnState(sessionId, turnId, 'running')
    await downloadedMissingReadinessModels(config, prompt, abortController.signal)
    await ready()
    started = true

    const workspaceDir = fs.realpathSync(path.resolve(config.workspaceDir))
    const contextWindow = hermesContextWindow(modelConfig)
    if (contextWindow < HERMES_MIN_CONTEXT) {
      translator.notice(
        `This model runs with a ${contextWindow}-token context; Hermes expects at least ` +
          `${HERMES_MIN_CONTEXT}, so long sessions may overflow.`,
      )
    }
    const onUsage = (usage: CompletionUsage) =>
      translator.stepUsage(
        {
          inputTokens: usage.prompt_tokens ?? 0,
          outputTokens: usage.completion_tokens ?? 0,
          cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
        },
        contextWindow,
      )
    const target = hermesProxyTarget(
      modelConfig,
      config.readiness?.llmModelName,
      { onUsage },
      await hermesCloudProviderLabel(modelConfig),
    )
    const hermesId = target.id
    proxy.setTarget(target)
    const attachments = await storedAttachmentsFolder(config, workspaceDir)
    holdMediaSpecialist(sessionId, turnId, mediaSpecialistSetup(config))
    holdDirectMediaTurn(sessionId, turnId, config.toolSpecs, prompt)
    const turnTools = await aipgToolsFor(
      config,
      workspaceDir,
      attachments,
      turnMediaSource(sessionId),
    )
    aipgTools = turnTools.tools
    aipgSkills = turnTools.skills
    carriedCapabilities = turnTools.capabilityIds
    mcp.setTurn({
      tools: aipgTools,
      workspaceDir,
      signal: abortController.signal,
      onResult: (toolName, result) =>
        aipgResults.set(toolName, [...(aipgResults.get(toolName) ?? []), result]),
    })

    await service.prepareRun({
      workspaceDir,
      contextLength: contextWindow,
      ...(hermesId ? { model: hermesId } : {}),
      fileTools: hermesFileTools(config),
      toolSearch: modelConfig.source === 'cloud',
    })
    const starting = {
      id: `hermes-start-${turnId}`,
      category: 'backend' as const,
      label: 'Starting Hermes Agent…',
      scope: { kind: 'chat' as const, conversationKey: sessionId },
      state: 'active' as const,
    }
    let startedGateway = false
    try {
      const status = await service.startForRun(turnTools.catalog, () => {
        startedGateway = true
        emitActivity('begin', starting)
      })
      if (status !== 'running') throw new Error('Hermes Agent failed to start.')
    } finally {
      if (startedGateway) emitActivity('end', { ...starting, state: 'done' })
    }
    gateway = { baseUrl: service.baseUrl, key: service.getApiKey() }

    const instructions = hermesInstructions({
      presetInstructions: config.instructions,
      hasAipgTools: aipgTools.length > 0,
      skills: aipgSkills,
      now: new Date(),
      contextWindow,
    })
    const input = hermesRunInput(prompt, attachments, turnTools.documentSearch)
    const created = await hermesFetch(gateway.baseUrl, gateway.key, '/v1/runs', {
      method: 'POST',
      headers: { 'Idempotency-Key': turnId },
      body: JSON.stringify({
        input,
        session_id: sessionId,
        ...(instructions ? { instructions } : {}),
      }),
      signal: abortController.signal,
    })
    if (!created.ok) throw new Error(`Hermes refused the run: ${await created.text()}`)
    runId = ((await created.json()) as { run_id: string }).run_id

    const stop = () => {
      if (!gateway || !runId) return
      void hermesFetch(gateway.baseUrl, gateway.key, `/v1/runs/${runId}/stop`, {
        method: 'POST',
        body: '{}',
      }).catch(() => undefined)
    }
    abortController.signal.addEventListener('abort', stop, { once: true })
    const events = await hermesFetch(gateway.baseUrl, gateway.key, `/v1/runs/${runId}/events`, {
      headers: { accept: 'text/event-stream' },
      signal: abortController.signal,
    })
    if (!events.ok || !events.body) throw new Error(`Hermes event stream failed (${events.status})`)

    let terminal: HermesRunEvent | undefined
    for await (const event of readSseEvents(events.body)) {
      translator.handle(event)
      if (translator.isTerminal(event)) {
        terminal = event
        break
      }
    }
    abortController.signal.removeEventListener('abort', stop)
    if (abortController.signal.aborted) throw new Error('Turn cancelled.')
    if (!terminal) throw new Error('Hermes closed the event stream before the run finished.')
    if (terminal.event !== 'run.completed') {
      throw new Error(
        typeof terminal.error === 'string' && terminal.error
          ? terminal.error
          : `Hermes run ended: ${terminal.event}`,
      )
    }
    reply = typeof terminal.output === 'string' ? terminal.output : undefined
    translator.finish()
    return { success: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (abortController.signal.aborted && !started) {
      logger.info(`hermes turn cancelled before it ran: ${message}`, LOG_SOURCE)
      return { success: false, error: message }
    }
    logger.error(`hermes turn failed: ${message}`, LOG_SOURCE)
    translator.fail(message)
    if (!abortController.signal.aborted) failedWith = message
    return { success: false, error: message }
  } finally {
    integration?.mcp.setTurn(null)
    integration?.proxy.setTarget(null)
    if (turnQueueHolder() === turnId) setTurnChatBackendLoad(null)
    finishTextRequest(turnId)
    // Ahead of releasing the session, or the dashboard mirror would copy this turn back in.
    const gatewayAccess = started ? service.gatewayAccess() : undefined
    if (gatewayAccess) await markHermesSessionMirrored(sessionId, gatewayAccess)
    if (agentTurns.get(sessionId) === turn) agentTurns.delete(sessionId)
    releaseMediaSpecialist(sessionId, turnId)
    releaseDirectMediaTurn(sessionId, turnId)
    const end: AgentTurnEnd =
      failedWith !== undefined
        ? { sessionId, turnId, outcome: 'failed', error: failedWith }
        : abortController.signal.aborted
          ? { sessionId, turnId, outcome: 'cancelled' }
          : { sessionId, turnId, outcome: 'completed', reply }
    reportAgentTurnEnd(end)
    writeTurnSummary(
      agentTurnSummary({
        config,
        turnId,
        harness: 'hermes',
        contextWindow: hermesContextWindow(modelConfig),
        ...(carriedCapabilities ? { capabilities: carriedCapabilities } : {}),
        toolNames: aipgTools.map((tool) => tool.name),
        startedAt,
        endedAt: new Date(),
        end,
      }),
    )
    if (inSession) await inSession.settle(end)
    if (sessionRef) releaseSessionTurn(sessionRef, turnId)
    emitAgentTurnDone(sessionId, turnId)
  }
}
