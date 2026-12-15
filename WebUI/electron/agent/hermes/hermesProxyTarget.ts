import { llmServerBaseUrl } from '../../adapters/llmServerSnapshot.ts'
import { HERMES_MIN_CONTEXT } from '../../adapters/backends/hermesConfig.ts'
import { cloudAuthHeaders, copySamplingParams, modelContextWindow } from '../piModelRuntime.ts'
import { outputTokenBudget } from '../piCompaction.ts'
import type { AgentModeModelConfig } from '@/types/agentIpc'
import type { HermesProxyTarget } from './hermesLlmProxy.ts'
import { hermesModelId, turnModelChoice } from './hermesModelId.ts'

export function hermesContextWindow(modelConfig: AgentModeModelConfig): number {
  return modelConfig.source === 'cloud'
    ? modelContextWindow(modelConfig)
    : (modelConfig.contextWindow ?? HERMES_MIN_CONTEXT)
}

/** Where the proxy sends Hermes' requests for this model, and what it rewrites them with. */
export function hermesProxyTarget(
  modelConfig: AgentModeModelConfig,
  llmModelName: string | undefined,
  extras: Pick<HermesProxyTarget, 'onUsage' | 'onCallTimings'> = {},
  /** How the model list names this cloud provider (`cloudProviderLabels`). */
  cloudProviderLabel?: string,
): HermesProxyTarget {
  const choice = turnModelChoice(modelConfig, llmModelName)
  const labelled =
    choice?.backend === 'cloud' && cloudProviderLabel
      ? { ...choice, providerId: cloudProviderLabel }
      : choice
  const id = labelled ? hermesModelId(labelled) : undefined
  const contextWindow = hermesContextWindow(modelConfig)
  if (modelConfig.source === 'cloud') {
    return {
      id,
      baseUrl: () => modelConfig.upstreamBaseUrl,
      model: modelConfig.model,
      headers: cloudAuthHeaders(modelConfig),
      ...(modelConfig.temperature !== undefined
        ? { samplingParams: { temperature: modelConfig.temperature } }
        : {}),
      contextWindow,
      ...extras,
    }
  }
  return {
    id,
    baseUrl: () => llmServerBaseUrl(modelConfig.backend!) ?? modelConfig.baseUrl,
    model: modelConfig.model,
    samplingParams: copySamplingParams(modelConfig.samplingParams, modelConfig.backend),
    local: true,
    contextWindow,
    maxOutputTokens: outputTokenBudget(contextWindow, 'local'),
    ...extras,
  }
}
