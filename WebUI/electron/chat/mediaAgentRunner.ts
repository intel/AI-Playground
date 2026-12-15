import {
  NoSuchToolError,
  wrapLanguageModel,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai'
import { jsonSchema, tool } from '@ai-sdk/provider-utils'
import type { JSONSchema7, LanguageModelV4Prompt } from '@ai-sdk/provider'
import { appLoggerInstance } from '../observability/logger'
import { createToolAgent, type ToolAgentEvent, type ToolAgentRunOptions } from '@/lib/toolAgent'
import { presetNamedIn, repairWorkflowToolInput, workflowForCall } from '@/lib/comfyToolRepair'
import { slimItemSettings } from '@/lib/mediaAgentResult'
import type {
  ChatToolSpec,
  MediaAgentRunRequest,
  MediaAgentRunResult,
  WorkflowRepairData,
} from '@/types/chatIpc'
import { emitMediaAgentEvent, endMediaAgentRun } from '../kernel/kernelBus'
import { runMediaRequest } from '../kernel/orchestrator'
import { markDelegatedMediaRun, noteMainChatTurnContext } from '../observability/laminar'
import { createMainChatModel } from './chatModelMain'
import { llmServerAcceptsImages } from '../adapters/llmServerSnapshot'
import { executeChatComfyTool } from './chatComfyTool'
import { toolDeclinedOutput } from '../artifact/inProcessComfy'
import type { EnableGate } from '../permissions/enableGate'
import { switchedOffMediaPresetsSection } from '@/types/agentCapabilities'
import {
  MEDIA_SPECIALIST_TOOLS,
  isMediaSpecialistTool,
  switchedOffTools,
} from '@/lib/mediaSpecialistSwitches'
import { sessionDeviceFromTrace } from '../artifact/mediaDeviceGate.ts'

// ── Nested media specialist, run in main (docs/architecture-target.md §8) ───
//
// The nested LLM loop runs here. Its catalog is Comfy only (comfyUI /
// comfyUiImageEdit), executed in-process against the Artifact runner — the same
// `executeChatComfyTool` Chat parent turns use when delegation is off. Live
// progress is `media-agent-event` kernel events. Inner tools are built here so
// this file does not import turnEngine (that cycle dropped `media` execute
// returns as `output: null`).

const appLogger = appLoggerInstance

type MediaAgentRunArgs = MediaAgentRunRequest & {
  readMediaAsDataUri?: (url: string) => Promise<string>
  /** Workflows whose download the user declined; the caller keeps them for its session. */
  declinedWorkflows?: Set<string>
  /** The Turn's Enable Requests; without it nothing switched off is offered. */
  enableGate?: EnableGate
  /** The user's prompt to the parent turn, whose `request` can drop a preset the user named. */
  userPrompt?: string
}

type RepairData = MediaAgentRunRequest['repairData']

const SWITCHED_OFF_TOOL_NOTE =
  'switched off in this Session — calling it when the request needs it asks the user to switch it on'

type InnerExecOptions = {
  toolCallId?: string
  messages?: ModelMessage[]
  abortSignal?: AbortSignal
}

const SLIM_IMAGE_KEYS = ['id', 'type', 'imageUrl', 'videoUrl', 'model3dUrl', 'mode'] as const

const activeRuns = new Map<string, AbortController>()

function slimInnerComfyOutput(output: Record<string, unknown>): Record<string, unknown> {
  const images = Array.isArray(output.images) ? output.images : []
  return {
    ...(typeof output.success === 'boolean' ? { success: output.success } : {}),
    ...(typeof output.message === 'string' ? { message: output.message } : {}),
    ...(output.declined === true ? { declined: true } : {}),
    ...(typeof output.size === 'string' ? { size: output.size } : {}),
    ...(typeof output.sizeNotice === 'string' ? { sizeNotice: output.sizeNotice } : {}),
    images: images.map((item) => {
      if (typeof item !== 'object' || item === null) return item
      const media = item as Record<string, unknown>
      const slim: Record<string, unknown> = {}
      for (const key of SLIM_IMAGE_KEYS) {
        if (media[key] !== undefined) slim[key] = media[key]
      }
      // The workflow names stay, so a settled turn can still say which one made the image.
      const settings = slimItemSettings(media.settings as Record<string, unknown> | undefined)
      if (Object.keys(settings).length > 0) slim.settings = settings
      return slim
    }),
  }
}

function allowedWorkflowsOf(
  repairData: MediaAgentRunRequest['repairData'],
  toolName: string,
): { allowedWorkflows?: string[] } {
  const data = toolName === 'comfyUiImageEdit' ? repairData?.comfyUiImageEdit : repairData?.comfyUI
  return data ? { allowedWorkflows: data.names } : {}
}

async function executeInnerComfy(
  request: MediaAgentRunArgs,
  toolName: string,
  input: unknown,
  execOptions: InnerExecOptions,
  controller: AbortController,
): Promise<{
  /** What the inner tool produced, full generation settings included — the transcript's only source. */
  raw: Record<string, unknown>
  /** What the specialist's own context sees, stripped to what the model needs. */
  slim: Record<string, unknown>
}> {
  const raw = await executeChatComfyTool({
    toolName,
    input,
    messages: execOptions.messages,
    abortSignal: execOptions.abortSignal ?? controller.signal,
    origin: request.origin,
    owner: {
      kind: 'tool',
      toolCallId: execOptions.toolCallId ?? request.runKey,
      parentToolCallId: request.runKey,
    },
    conversationKey: request.conversationKey,
    keepModelsLoaded: request.keepModelsLoaded ?? false,
    declinedWorkflows: request.declinedWorkflows,
    sessionDevice: request.sessionDevice ?? sessionDeviceFromTrace(request.model.trace),
    ...allowedWorkflowsOf(request.repairData, toolName),
    ...(request.enableGate ? { enableGate: request.enableGate } : {}),
  })
  const slim = slimInnerComfyOutput(raw)
  console.info(
    `[mediaAgent] inner ${toolName} returned ${Array.isArray(slim.images) ? slim.images.length : 0} image(s)`,
  )
  return { raw, slim }
}

function offeredWorkflows(data: WorkflowRepairData): string[] {
  return [...data.names, ...(data.switchedOff ?? [])]
}

function withWorkflowEnum(schema: Record<string, unknown>, names: string[]): JSONSchema7 {
  const properties = schema.properties as Record<string, JSONSchema7> | undefined
  const workflow = properties?.workflow
  if (!workflow || !Array.isArray(workflow.enum)) return schema as JSONSchema7
  const widened = [...new Set([...workflow.enum, ...names])]
  return { ...schema, properties: { ...properties, workflow: { ...workflow, enum: widened } } }
}

function withoutSwitchedOff(repairData: RepairData): RepairData {
  if (!repairData) return repairData
  const strip = (data?: WorkflowRepairData) => {
    if (!data || data.toolSwitchedOff) return undefined
    const { switchedOff: _off, ...rest } = data
    return rest
  }
  return {
    comfyUI: strip(repairData.comfyUI),
    comfyUiImageEdit: strip(repairData.comfyUiImageEdit),
  }
}

function switchedOffSection(repairData: RepairData): string {
  const tools = switchedOffTools(repairData).map((tool) => `- ${tool} (${SWITCHED_OFF_TOOL_NOTE})`)
  const presets = MEDIA_SPECIALIST_TOOLS.flatMap((tool) =>
    (repairData?.[tool]?.switchedOff ?? []).map((name) => `${tool}: ${name}`),
  )
  return (
    (tools.length > 0 ? `\n\nTools switched off in this Session:\n${tools.join('\n')}` : '') +
    switchedOffMediaPresetsSection(presets, 'a tool')
  )
}

/** The prompt guidelines of the default workflows and of every workflow the request names. */
const PROMPT_TOKEN = /<[A-Za-z][^<>]*>/

export function guidelinesSection(
  guidelines: MediaAgentRunRequest['guidelines'],
  request: string,
): string {
  const asked = request.toLowerCase()
  // A guideline that defines a prompt token (`<Picture 1>`) is needed wherever its workflow is picked.
  const relevant = (guidelines ?? []).filter(
    (g) => g.isDefault || asked.includes(g.workflow.toLowerCase()) || PROMPT_TOKEN.test(g.text),
  )
  if (relevant.length === 0) return ''
  const lines = relevant.map((g) => `- ${g.workflow}: ${g.text}`)
  return `\n\nPrompt guidelines for the workflows you are most likely to use:\n${lines.join('\n')}`
}

function innerComfyTools(
  specs: ChatToolSpec[],
  repairData: RepairData,
  execute: (spec: ChatToolSpec, input: unknown, execOptions: InnerExecOptions) => Promise<unknown>,
): ToolSet {
  const tools: ToolSet = {}
  for (const spec of specs) {
    const data: WorkflowRepairData | undefined =
      spec.name === 'comfyUiImageEdit'
        ? repairData?.comfyUiImageEdit
        : spec.name === 'comfyUI'
          ? repairData?.comfyUI
          : undefined
    const offered = data ? offeredWorkflows(data) : []
    tools[spec.name] = tool({
      description: spec.description,
      inputSchema: data
        ? jsonSchema(withWorkflowEnum(spec.inputSchema, offered), {
            validate: async (value: unknown) => {
              const workflow = (value as { workflow?: unknown } | null)?.workflow
              if (typeof workflow === 'string' && offered.includes(workflow)) {
                return { success: true as const, value }
              }
              return {
                success: false as const,
                error: new Error(
                  `Invalid workflow ${
                    typeof workflow === 'string' ? `"${workflow}"` : '(missing)'
                  } for ${spec.name}. Valid Media Presets: ${offered.join(', ')}`,
                ),
              }
            },
          })
        : jsonSchema(spec.inputSchema as JSONSchema7),
      execute: (input: unknown, execOptions: InnerExecOptions) => execute(spec, input, execOptions),
    }) as ToolSet[string]
  }
  return tools
}

/** Parse a data URI into the file message the nested edit tool discovers. */
function sourceImageMessage(dataUri: string): ModelMessage {
  const mediaType = /^data:(image\/[a-z+.-]+);/i.exec(dataUri)?.[1] ?? 'image/png'
  return {
    role: 'user',
    content: [{ type: 'file', mediaType, data: dataUri }],
  }
}

const HIDDEN_IMAGE_TEXT = 'A source image is attached for the edit tools; you cannot see it.'

function withoutImages(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  return prompt.map((message) =>
    message.role === 'user'
      ? {
          ...message,
          content: message.content.map((part) =>
            part.type === 'file' && part.mediaType.startsWith('image/')
              ? { type: 'text' as const, text: HIDDEN_IMAGE_TEXT }
              : part,
          ),
        }
      : message,
  )
}

// Only the request is filtered: the edit tools find the Source Image in the loop's own history.
function hideImagesFromModel(model: LanguageModel): LanguageModel {
  if (typeof model === 'string') return model
  return wrapLanguageModel({
    model,
    middleware: {
      transformParams: async ({ params }) => ({ ...params, prompt: withoutImages(params.prompt) }),
    },
  })
}

/**
 * Runs one delegated media request. Its tools execute in-process; edit
 * source-image discovery reads the nested ModelMessage history in main.
 */
export async function runMediaAgentInMain(
  request: MediaAgentRunArgs,
  abortSignal?: AbortSignal,
): Promise<MediaAgentRunResult> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (abortSignal?.aborted) {
    const error = new Error('Media specialist run aborted.')
    error.name = 'AbortError'
    throw error
  }
  abortSignal?.addEventListener('abort', onAbort, { once: true })
  activeRuns.set(request.runKey, controller)
  let settled: 'done' | 'failed' = 'failed'
  try {
    // One media-request bracket at a time, and never while a generation holds
    // the GPU for media: the bracket's own LLM steps need the chat backend
    // (the orchestrator's request lane — the old renderer pipeline's
    // queueMediaRequest, moved to where the specialist runs).
    const result = await runMediaRequest(() => runMediaAgentBracket(request, controller), {
      runKey: request.runKey,
      conversationKey: request.conversationKey,
      abortSignal: controller.signal,
    })
    settled = 'done'
    return result
  } finally {
    abortSignal?.removeEventListener('abort', onAbort)
    // A stopped turn may never settle its tool part, so the timeline ends on this.
    emitMediaAgentEvent(request.runKey, { type: 'run-end', state: settled })
    endMediaAgentRun(request.runKey)
    activeRuns.delete(request.runKey)
  }
}

async function runMediaAgentBracket(
  request: MediaAgentRunArgs,
  controller: AbortController,
): Promise<MediaAgentRunResult> {
  const repairData = request.enableGate
    ? request.repairData
    : withoutSwitchedOff(request.repairData)
  const named = presetOnlyTheUserNamed(request, repairData)
  const inner: MediaAgentRunArgs = {
    ...request,
    request: named
      ? `${request.request}\n\nThe user asked for the "${named}" preset.`
      : request.request,
    repairData,
    declinedWorkflows: request.declinedWorkflows ?? new Set<string>(),
  }
  const priorMessages: ModelMessage[] = request.sourceImage
    ? [sourceImageMessage(request.sourceImage)]
    : []
  const captured: MediaAgentRunResult['steps'] = []
  const toolSpecs = request.toolSpecs.filter(
    (spec) =>
      request.enableGate ||
      !isMediaSpecialistTool(spec.name) ||
      !request.repairData?.[spec.name]?.toolSwitchedOff,
  )
  const tools = innerComfyTools(toolSpecs, repairData, async (spec, asked, exec) => {
    if (!isMediaSpecialistTool(spec.name)) {
      throw new Error(`${spec.name} is not a media specialist tool`)
    }
    const input = withRequestedWorkflow(asked, inner.request, repairData?.[spec.name])
    appLogger.info(
      `specialist calls ${spec.name} with workflow ${JSON.stringify(workflowOf(asked))}` +
        (input === asked ? '' : `; running ${JSON.stringify(workflowOf(input))}`),
      'mediaAgent',
      true,
    )
    if (
      repairData?.[spec.name]?.toolSwitchedOff &&
      !(await inner.enableGate?.grant(
        { kind: 'tool', name: spec.name },
        request.runKey,
        controller.signal,
      ))
    ) {
      const declined = toolDeclinedOutput(spec.name)
      captured.push({ toolName: spec.name, input, output: declined })
      return declined
    }
    const { raw, slim } = await executeInnerComfy(inner, spec.name, input, exec, controller)
    // The captured steps are the transcript's items: they keep the full
    // generation settings. Only the value returned to the specialist's
    // context is slim.
    captured.push({ toolName: spec.name, input, output: raw })
    return slim
  })
  const agent = createToolAgent({
    name: 'mediaAgent',
    system: () =>
      request.system +
      guidelinesSection(request.guidelines, inner.request) +
      switchedOffSection(repairData),
    tools: () => tools,
    maxSteps: 6,
  })
  const onEvent = (event: ToolAgentEvent) => emitMediaAgentEvent(request.runKey, event)
  // Tracing: the run carries the context its request shipped, and its spans
  // belong inside the `media` tool call of the parent turn (no-ops without a
  // Laminar config).
  noteMainChatTurnContext(request.model.trace)
  markDelegatedMediaRun()
  const vision =
    request.model.supportsVision === true &&
    (request.model.backend === 'cloud' || llmServerAcceptsImages(request.model.backend))
  const model = createMainChatModel(request.model)
  const result = await agent.run({
    model: vision ? model : hideImagesFromModel(model),
    request: inner.request,
    priorMessages,
    ...(request.readMediaAsDataUri
      ? {
          presentGeneratedImages: {
            read: request.readMediaAsDataUri,
            vision,
          },
        }
      : {}),
    abortSignal: controller.signal,
    repairToolCall: repairData ? buildRepair(inner) : undefined,
    onEvent,
  })
  return { text: result.text, steps: captured.length > 0 ? captured : result.steps }
}

function workflowOf(input: unknown): unknown {
  return (input as { workflow?: unknown } | null)?.workflow ?? '(none)'
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/** A preset the user's prompt names that the parent's request dropped. */
function presetOnlyTheUserNamed(
  request: MediaAgentRunArgs,
  repairData: RepairData,
): string | undefined {
  if (!request.userPrompt) return undefined
  const offered = MEDIA_SPECIALIST_TOOLS.flatMap((tool) => {
    const data = repairData?.[tool]
    return data ? offeredWorkflows(data) : []
  })
  const named = presetNamedIn(request.userPrompt, offered)
  return named && !presetNamedIn(request.request, [named]) ? named : undefined
}

function withRequestedWorkflow(
  input: unknown,
  requestText: string,
  data: WorkflowRepairData | undefined,
): unknown {
  if (!data || !input || typeof input !== 'object') return input
  const workflow = workflowForCall(
    (input as { workflow?: unknown }).workflow,
    requestText,
    offeredWorkflows(data),
    data.defaultWorkflow,
  )
  return workflow ? { ...input, workflow } : input
}

// A model that leaves out the workflow would get the default, even for a request naming a preset.
function withNamedPreset(
  rawInput: string,
  requestText: string,
  data: WorkflowRepairData,
): string | null {
  const input = safeParse(rawInput)
  if (!input || typeof input !== 'object') return null
  const workflow = (input as { workflow?: unknown }).workflow
  if (typeof workflow === 'string' && workflow.trim() !== '') return null
  const named = presetNamedIn(requestText, offeredWorkflows(data))
  return named ? JSON.stringify({ ...input, workflow: named }) : null
}

function buildRepair(
  request: MediaAgentRunRequest,
): NonNullable<ToolAgentRunOptions['repairToolCall']> {
  return async ({ toolCall, error }) => {
    if (NoSuchToolError.isInstance(error)) return null
    const data: WorkflowRepairData | undefined =
      toolCall.toolName === 'comfyUiImageEdit'
        ? request.repairData?.comfyUiImageEdit
        : toolCall.toolName === 'comfyUI'
          ? request.repairData?.comfyUI
          : undefined
    if (!data) return null
    const repaired =
      withNamedPreset(toolCall.input, request.request, data) ??
      repairWorkflowToolInput(toolCall.input, data)
    appLogger.info(
      `specialist ${toolCall.toolName} input failed validation, workflow ` +
        `${JSON.stringify(workflowOf(safeParse(toolCall.input)))} → ` +
        (repaired === null ? 'not repaired' : JSON.stringify(workflowOf(JSON.parse(repaired)))),
      'mediaAgent',
      true,
    )
    if (repaired === null) return null
    return { ...toolCall, input: repaired }
  }
}

/**
 * The renderer aborts its tool call (stopped turn, Pi tool abort) → cancel the
 * nested run: aborting the stream also aborts the inner Comfy calls, which run
 * here and take the same signal, so a stopped run stops its ComfyUI work.
 */
export function cancelMediaAgentRun(runKey: string): void {
  const controller = activeRuns.get(runKey)
  if (!controller) {
    appLogger.warn(`media agent cancel for unknown run ${runKey}`, 'chat')
    return
  }
  controller.abort()
}

/** Main calls this when the kernel window changes. */
export function activeMediaAgentRunKeys(): string[] {
  return [...activeRuns.keys()]
}
