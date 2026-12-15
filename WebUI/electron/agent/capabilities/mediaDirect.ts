import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import {
  jsonSchemaParameters,
  mediaToolResult,
  saveGeneratedMediaToWorkspace,
  workspaceFileToDataUri,
} from '../piCustomTools.ts'
import { loadPi } from '../piRuntime.ts'
import type { AgentToolSpec, CapabilityHost } from './types.ts'
import { switchedOffMediaPresetsSection } from '@/types/agentCapabilities'
import { workflowForCall } from '@/lib/comfyToolRepair'
import { appLoggerInstance } from '../../observability/logger.ts'
import {
  runInProcessComfyTool,
  setMediaCatalogProvider,
  resetMediaCatalogProviderForTest,
  type InProcessComfyArgs,
} from '../../artifact/inProcessComfy.ts'

export { setMediaCatalogProvider, resetMediaCatalogProviderForTest }

// ── direct media tools, in-process ────────────────────────────────────────────
//
// `generateImage` / `editImage` executed beside the artifact runner in main
// (architecture-target §8 step 5): workflow resolution and the GPU queue live
// in `inProcessComfy.ts`, shared with the NL media specialist's inner Comfy
// tools (step 12). Only the specs are still shipped by the renderer.

type DirectArgs = InProcessComfyArgs & { sourceImagePath?: unknown }

// Models leave the workflow out, copy the default, or copy a listed name with its suffix, even when
// the user named a preset.
function workflowForPrompt(
  args: DirectArgs,
  spec: AgentToolSpec,
  prompt: string | undefined,
): string | undefined {
  const offered = [...(spec.allowedWorkflows ?? []), ...(spec.switchedOffWorkflows ?? [])]
  return workflowForCall(args.workflow, prompt ?? '', offered, spec.defaultWorkflow)
}

async function runDirectTool(
  host: CapabilityHost,
  spec: AgentToolSpec,
  rawArgs: DirectArgs,
  toolCallId: string,
  declinedWorkflows: Set<string>,
  signal?: AbortSignal,
): Promise<unknown> {
  const isEdit = spec.name === 'editImage'
  const turn = host.media.directMedia()
  const current = turn?.specs.get(spec.name) ?? spec
  const named = workflowForPrompt(rawArgs, current, turn?.prompt)
  if (named) {
    appLoggerInstance.info(
      `${spec.name} asked for workflow ${JSON.stringify(rawArgs.workflow)}; running "${named}"`,
      'mediaDirect',
      true,
    )
  }
  return await runInProcessComfyTool({
    kind: isEdit ? 'edit' : 'create',
    toolName: spec.name,
    declinedWorkflows,
    ...(current.allowedWorkflows ? { allowedWorkflows: current.allowedWorkflows } : {}),
    ...(turn?.gate ? { enableGate: turn.gate } : {}),
    args: {
      ...rawArgs,
      ...(named ? { workflow: named } : {}),
      defaultWorkflow: current.defaultWorkflow,
    },
    source: isEdit ? (rawArgs.sourceImagePath as string | undefined) : undefined,
    origin: 'agent',
    ...(toolCallId ? { owner: { kind: 'tool' as const, toolCallId } } : {}),
    // The turn that is awaiting this call occupies the GPU as text; without its
    // key the nested run waits for that occupancy to clear and deadlocks.
    conversationKey: host.sessionId,
    keepModelsLoaded: host.keepModelsLoaded,
    ...(host.sessionDevice ? { sessionDevice: host.sessionDevice } : {}),
    signal,
  })
}

/** Builds the in-process `generateImage` / `editImage` tools for the shipped specs. */
export async function buildDirectMediaTools(
  host: CapabilityHost,
  specs: AgentToolSpec[],
): Promise<ToolDefinition[]> {
  const pi = await loadPi()
  const { workspaceDir } = host
  const declinedWorkflows = new Set<string>()
  return Promise.all(
    specs.map(
      (spec) =>
        pi.defineTool({
          name: spec.name,
          label: spec.name,
          description:
            spec.description +
            switchedOffMediaPresetsSection(spec.switchedOffWorkflows ?? [], 'this tool'),
          parameters: jsonSchemaParameters(spec.inputSchema),
          execute: async (toolCallId, params, signal) => {
            const args = { ...(params as DirectArgs) }
            for (const key of spec.workspacePathInputs ?? []) {
              const value = args[key as keyof DirectArgs]
              if (typeof value === 'string' && value !== '') {
                ;(args as Record<string, unknown>)[key] = workspaceFileToDataUri(host, value)
              }
            }
            const result = await runDirectTool(
              host,
              spec,
              args,
              toolCallId,
              declinedWorkflows,
              signal ?? undefined,
            )
            return mediaToolResult(
              await saveGeneratedMediaToWorkspace(
                result,
                workspaceDir,
                host.sessionMedia,
                host.sessionId,
              ),
            )
          },
        }) as ToolDefinition,
    ),
  )
}
