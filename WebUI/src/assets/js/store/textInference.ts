import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { z } from 'zod'
import { demoAwareStorage } from '../demoAwareStorage'
import {
  makeFileBackedPreference,
  type FileBackedPreferencesApi,
} from '@/lib/fileBackedPreferences'
import { useBackendServices } from './backendServices'
import { useModels } from './models'
import type { EmbedInquiry, IndexedDocument } from '@/types/rag'
import type { PhisonKmIngestConfig } from '@/types/phisonKmRag'
import {
  llmBackendTypes,
  npuPromptLen,
  reasoningEfforts,
  type InferenceDefaults,
  type ReasoningEffort,
} from '@/types/shared'
import {
  isAdoptable,
  recommendedReasoningEffort,
  resolveSampling,
  toRequestBody,
} from '@/lib/samplingDefaults'
import { notify, requestDownload } from '@/assets/js/permissions/permissions'
import {
  claimOvmsMtpStaleNotice,
  normalizeNumAssistantTokens,
  OVMS_MTP_ASSISTANT_TOKENS,
  ovmsMtpRequestFields,
} from '@/lib/ovmsMtp'
import { usePresets, type ChatPreset } from './presets'
import { useDeveloperSettings } from './developerSettings'
import { useCloudMode, CLOUD_DEFAULT_MODEL, ASSUME_ALL_CAPABILITIES } from './cloudMode'
import { useConversations } from './conversations'
import * as toast from '@/assets/js/toast.ts'
import { useActivities } from './activities'
import { useI18N } from './i18n'
import { useErrors } from './errors'
import { createAppError } from '../errors/appError'
import { buildChatModelConfig } from '@/lib/chatModel'
import { useUIStore } from './ui'
import { renamePresetSettings } from '@/lib/presetRenames'
import { npuModelFor, repairChatSettings } from '@/lib/chatSettingsRepair'
import {
  sessionSettingsToBag,
  usesSessionSettings,
  withoutSessionOwnedKeys,
  type SettingsBag,
} from '@/lib/agentSessionSettings'
import { storedSessionInference, type StoredSessionInference } from '@/lib/storedSessionInference'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import { HYBRID_CLOUD_NAME } from '@/lib/cloudModeName'
import { boundMaxOutputTokens } from '@/lib/maxOutputTokens'
import { formatRagSources } from '@/lib/ragSources'
import {
  chatBackendSelectionLoad,
  skipGpuAdmissionFromKeepModelsLoaded,
} from '@/lib/chatBackendSelection'
import {
  allToolsOff,
  isToolEnabled,
  readLegacyToolEnablement,
  seedToolEnablementPerPreset,
  toolEnablementForPreset,
  type ToolEnablement,
} from '@/lib/builtinToolEnablement'
import { isWorkflowEnabled, resolveDefaultWorkflow } from '@/lib/mediaToolSettings'
import {
  cloudReasoningCapable as isCloudReasoningCapable,
  resolveThinkingOffSelection,
  type CloudThinkingOffSelection,
} from '@/lib/cloudReasoning'
import { createPhisonKmRag, PHISON_KM_CONTEXT_FLOOR } from '@/assets/js/phisonKmRag'
import { useModelPreferences } from './modelPreferences'
import { useProductMode } from './productMode'
import { pathKeyForCatalogModel } from '../models/library'
import { CLOUD_MODEL_PATH_KEY } from '../models/types'
import { mergeCapabilities } from '../models/overrides'
import { withPreferenceFlags } from '../models/favorites'
import {
  contextSizeSettingSupported as contextSizeSupportedFor,
  isNpuDevice,
} from '@/lib/llmBackendChoices'
import { modelSupportsThinkingToggle as supportsThinkingToggleFor } from '@/lib/llmModelChoices'
import { sessionIdOfChatKey } from '@/lib/sessionChat'
import {
  coerceDeviceMap,
  OVMS_STT_DEVICE_KEY,
  OVMS_TTS_DEVICE_KEY,
  resolveSessionDevice,
} from '@/lib/deviceChoice'
import {
  getStoredPreferredDevice,
  hydrateStoredPreferredDevice,
  preferredDeviceKey,
  seededDevicePicks,
} from '@/lib/preferredDevice'
import type { DeviceChoice } from '@/types/chatIpc'

const LlmBackendSchema = z.enum(llmBackendTypes)
export type LlmBackend = z.infer<typeof LlmBackendSchema>
type LlmBackendKV = { [key in LlmBackend]: string | null }

// `cloud` has no local Python service — inference is proxied to a remote
// provider URL — so it maps to null. Callers must tolerate the null lookup.
export const backendToService = {
  llamaCPP: 'llamacpp-backend',
  openVINO: 'openvino-backend',
  cloud: null,
} as const

export const backendToAipgBackendName = {
  openVINO: 'openvino',
  llamaCPP: 'llama_cpp',
} as const

export type LlmModel = {
  name: string
  displayName?: string
  quant?: string
  mmproj?: string
  type: LlmBackend
  active: boolean
  downloaded: boolean
  supportsToolCalling?: boolean
  supportsVision?: boolean
  supportsReasoning?: boolean
  supportsCoding?: boolean
  supportsAgentic?: boolean
  supportsThinkingToggle?: boolean
  /**
   * Cloud rows only: the model may be asked to think through a request
   * parameter — the provider advertised reasoning, the id is a GLM's, or the
   * user overrode the capability (lib/cloudReasoning's strict gate).
   * `supportsThinkingToggle` stays false for cloud models: `enable_thinking`
   * is a local-template kwarg remote providers may reject.
   */
  cloudReasoningCapable?: boolean
  /**
   * Cloud rows only: the resolved off-selection (lib/cloudReasoning) — the
   * model's own Edit-Capabilities word, its checkbox bundle, the provider's
   * bundle, or absent on a known provider to fall back to the auto dialect's
   * single shape.
   */
  cloudThinkingOff?: CloudThinkingOffSelection
  /**
   * Cloud rows only: this provider rejected the model's thinking-on request
   * (the ask direction's learned state, Edit Capabilities) — an on-turn sends
   * no ask parameter rather than fail.
   */
  cloudThinkingAskRejected?: boolean
  maxContextSize?: number
  inferenceDefaults?: InferenceDefaults
  llamaCppArgs?: string
  reasoningParser?: string
  enableMtp?: boolean
  npuSupport?: boolean
  largeMoe?: boolean
  requiresPhison?: boolean
  isPredefined?: boolean
  /** User preference from `store/modelPreferences.ts`; applied by pickers, not here. */
  favorite?: boolean
}

/**
 * Cloud model ids are remote and have no model directory, but favoriting one
 * should still work, so their preferences are keyed under this synthetic path
 * key. Defined in `models/types.ts` (pure) so the model library can build the
 * same id without importing this store; re-exported for existing importers.
 */
export { CLOUD_MODEL_PATH_KEY }

// Thinking model markers for different models
export const thinkingModels: Record<string, string> = {
  'OpenVINO/Qwen3-8B-int4-cw-ov': '</think>\n\n',
  'unsloth/gpt-oss-20b-GGUF/gpt-oss-20b-Q8_0.gguf': '<|start|>assistant<|channel|>final<|message|>',
  'OpenVINO/gpt-oss-20b-int4-ov': '<|start|>assistant<|channel|>final<|message|>',
}

// A friendly display name for each backend
export const textInferenceBackendDisplayName: Record<LlmBackend, string> = {
  llamaCPP: 'llamaCPP - GGUF',
  openVINO: 'OpenVINO',
  cloud: HYBRID_CLOUD_NAME,
}

export const textInferenceBackendDescription: Record<LlmBackend, string> = {
  llamaCPP:
    'Utilizes Llama.cpp for lightweight and portable AI solutions. Ideal for low-resource environments.',
  openVINO:
    'Optimized for Intel hardware with OpenVINO framework. Provides efficient and fast AI processing.',
  cloud:
    'Adds remote OpenAI-compatible endpoints alongside the local engines — hosted, cloud or another machine on your LAN — and uses them as if they were local.',
}

export const textInferenceBackendTags: Record<LlmBackend, string[]> = {
  llamaCPP: ['Lightweight', 'Portable'],
  openVINO: ['Intel', 'Optimized', 'Fast'],
  cloud: ['Remote', 'LAN', 'OpenAI-compatible'],
}

export const useTextInference = defineStore(
  'textInference',
  () => {
    const backendServices = useBackendServices()
    const models = useModels()
    const presetsStore = usePresets()
    const developerSettings = useDeveloperSettings()
    const cloudMode = useCloudMode()
    const conversations = useConversations()
    const activities = useActivities()
    const modelPreferences = useModelPreferences()
    const productMode = useProductMode()
    // Essentials keeps tool calling available but leaves it to the user to opt in.
    const toolsOffByDefault = computed(() => productMode.productMode === 'essentials')
    const activePreset = computed(() => {
      if (!presetsStore.activePresetName) return null
      const preset = presetsStore.presets.find((p) => p.name === presetsStore.activePresetName)
      if (preset && preset.type === 'chat') return preset as ChatPreset
      return null
    })
    const i18nState = useI18N().state
    const errors = useErrors()
    const uiStore = useUIStore()
    // Tracks the in-flight backend-preparation activity (begin/end are paired with
    // start/completeBackendPreparation).
    let backendPrepActivityId: string | null = null
    const backend = ref<LlmBackend>('llamaCPP')
    const selectionMemoryPaused = ref(0)
    function pauseChatBackendSelectionMemory(): () => void {
      selectionMemoryPaused.value += 1
      let released = false
      return () => {
        if (released) return
        released = true
        selectionMemoryPaused.value = Math.max(0, selectionMemoryPaused.value - 1)
      }
    }
    watch(
      backend,
      (next) => {
        if (typeof window === 'undefined') return
        const arm = window.electronAPI?.setLastChatBackendLoadActive
        if (!arm) return
        void arm(next !== 'cloud').catch((error: unknown) => {
          console.warn('Could not update last-chat-load arming:', error)
        })
      },
      { immediate: true },
    )
    const ragList = ref<IndexedDocument[]>([])
    const defaultSystemPrompt = `You are a helpful AI assistant embedded in an application called AI Playground, developed by Intel.
      You assist users by answering questions and providing information based on your training data and any additional context provided.`
    const systemPrompt = ref<string>(defaultSystemPrompt)

    const selectedModels = ref<LlmBackendKV>({
      llamaCPP: null,
      openVINO: null,
      cloud: null,
    })

    const selectedEmbeddingModels = ref<LlmBackendKV>({
      llamaCPP: null,
      openVINO: null,
      cloud: null,
    })

    /** Live loaded local model (kernel memory, step 14) — not the dropdown. */
    const loadedInferenceProfile = ref<
      import('@/types/kernelEvents').KernelInferenceProfile | null
    >(null)

    function applyInferenceProfile(
      profile: import('@/types/kernelEvents').KernelInferenceProfile | null,
    ): void {
      loadedInferenceProfile.value = profile
    }

    // Backend readiness state tracking
    const backendReadinessState = reactive({
      lastUsedModel: {
        llamaCPP: null,
        openVINO: null,
        cloud: null,
      } as LlmBackendKV,
      lastUsedContextSize: {
        llamaCPP: null,
        openVINO: null,
        cloud: null,
      } as Record<LlmBackend, number | null>,
      isPreparingBackend: false,
    })

    // Track if we're currently switching presets (for UI feedback)

    /**
     * A model's `favorite` flag, resolved from `modelPreferences` at the
     * point a list is derived. It deliberately does not live on the
     * `models.models` snapshot: that snapshot is only rebuilt by
     * `refreshModels()`, so a flag stored in it stays stale until the next catalog
     * refresh, while the computeds below re-run on the preference write itself.
     */
    const flagsForCatalogModel = (type: string, backend: string | undefined, name: string) => {
      const placement = pathKeyForCatalogModel(type, backend)
      return placement ? modelPreferences.flagsFor(placement.pathKey, name) : { favorite: false }
    }

    const llmModels: Ref<LlmModel[]> = computed(() => {
      const llmTypeModels = models.models.filter((m) =>
        (llmBackendTypes as readonly string[]).includes(m.type),
      )

      // Find first model for each type (already in priority order from models.json)
      const firstModelByType = new Map<string, string>()
      for (const m of llmTypeModels) {
        if (!firstModelByType.has(m.type)) {
          firstModelByType.set(m.type, m.name)
        }
      }

      // `favorite` is only a sort key for the pickers: this list also resolves
      // `activeModel`, the capability computeds and the download params, so
      // nothing here may filter models out on a presentation preference.
      const newModels: LlmModel[] = withPreferenceFlags(
        llmTypeModels.map((m) => {
          const selectedModelForType = selectedModels.value[m.type as LlmBackend]
          const hasValidSelection = llmTypeModels.some(
            (model) => model.name === selectedModelForType,
          )
          const isFirstForType = m.name === firstModelByType.get(m.type)

          return {
            name: m.name,
            displayName: m.displayName,
            quant: m.quant,
            mmproj: m.mmproj,
            type: m.type as LlmBackend,
            downloaded: m.downloaded ?? false,
            active: m.name === selectedModelForType || (!hasValidSelection && isFirstForType),
            supportsToolCalling: m.supportsToolCalling,
            supportsVision: m.supportsVision,
            supportsReasoning: m.supportsReasoning,
            supportsCoding: m.supportsCoding,
            supportsAgentic: m.supportsAgentic,
            supportsThinkingToggle: m.supportsThinkingToggle,
            maxContextSize: m.maxContextSize,
            inferenceDefaults: m.inferenceDefaults,
            llamaCppArgs: m.llamaCppArgs,
            reasoningParser: m.reasoningParser,
            enableMtp: m.enableMtp,
            npuSupport: m.npuSupport,
            largeMoe: m.largeMoe,
            requiresPhison: m.requiresPhison,
            isPredefined: m.isPredefined,
          }
        }),
        (m) => flagsForCatalogModel(m.type, undefined, m.name),
      )

      // Cloud Mode models are not downloaded locally — they come from the
      // selected provider's fetched /v1/models list. Surface them as type
      // 'cloud' models so the existing model dropdown (filtered by backend)
      // picks them up.
      if (cloudMode.isFeatureEnabled && cloudMode.selectedProvider) {
        // Fall back to a synthetic "default" model when the provider exposes
        // none, so the backend stays selectable and chattable (many providers
        // accept a placeholder model id — see CLOUD_DEFAULT_MODEL).
        const providerModels = cloudMode.selectedProvider.models.length
          ? cloudMode.selectedProvider.models
          : [CLOUD_DEFAULT_MODEL]
        const selectedCloud = selectedModels.value.cloud
        const hasValidCloudSelection = providerModels.includes(selectedCloud ?? '')
        providerModels.forEach((name, index) => {
          // Capabilities are parsed from the provider's /v1/models response;
          // models with no advertised capabilities are assumed fully capable so
          // capability-gated presets (e.g. Vision) can use them. `enable_thinking`
          // is a local-template kwarg remote providers may reject, so the thinking
          // toggle is never claimed for cloud models — reasoning is asked through
          // a request parameter instead (lib/cloudReasoning), gated on the
          // provider's own word: the strict `cloudReasoningCapable` below, not
          // the assumed `supportsReasoning`.
          const caps = cloudMode.capabilitiesFor(name)
          const overrides = modelPreferences.capabilityOverridesFor(CLOUD_MODEL_PATH_KEY, name)
          // A ticked Reasoning override also widens the strict gate: it asks
          // this model to think even when the provider advertised nothing.
          const cloudReasoningCapable = isCloudReasoningCapable({
            model: name,
            reasoningAdvertised: caps.reasoningAdvertised,
            overrideReasoning: overrides?.supportsReasoning,
          })
          const resolved = mergeCapabilities(
            {
              supportsToolCalling: caps.supportsToolCalling,
              supportsVision: caps.supportsVision,
              supportsReasoning: caps.supportsReasoning,
              maxContextSize: caps.contextLength,
            },
            overrides,
          )
          newModels.push({
            name,
            mmproj: undefined,
            type: 'cloud',
            downloaded: true, // remote — nothing to download
            active: name === selectedCloud || (!hasValidCloudSelection && index === 0),
            supportsToolCalling: resolved.supportsToolCalling,
            supportsVision: resolved.supportsVision,
            supportsReasoning: resolved.supportsReasoning,
            supportsCoding: resolved.supportsCoding,
            supportsAgentic: resolved.supportsAgentic,
            supportsThinkingToggle: false,
            cloudReasoningCapable,
            // Model word first, then the model's own checkbox bundle, then the
            // provider's — and with nothing stored at all, a known provider's
            // single dialect shape (resolveThinkingOffSelection).
            cloudThinkingOff: resolveThinkingOffSelection(
              overrides?.thinkingOffParam,
              cloudMode.selectedProvider?.thinkingOffToggles,
              {
                model: name,
                upstreamBaseUrl: cloudMode.selectedProvider?.baseUrl ?? '',
                modelToggles: overrides?.thinkingOffToggles,
              },
            ),
            // The ask direction's own learned state: this server rejected the
            // model's thinking-on request, so an on-turn asks for nothing.
            cloudThinkingAskRejected: overrides?.thinkingAskRejected === true,
            // From the provider's `context_length`; undefined when it stays
            // silent, in which case consumers fall back to their own defaults.
            maxContextSize: resolved.maxContextSize,
            // Sampling recommendations come from our own catalog, which only
            // describes local models.
            inferenceDefaults: undefined,
            llamaCppArgs: undefined,
            reasoningParser: undefined,
            enableMtp: undefined,
            npuSupport: resolved.npuSupport,
            largeMoe: resolved.largeMoe,
            requiresPhison: undefined,
            isPredefined: false,
            // Cloud model ids have no on-disk path of their own, so their flags
            // are keyed under the dedicated CLOUD_MODEL_PATH_KEY — which is what
            // lets a cloud model be favorited like any other.
            ...modelPreferences.flagsFor(CLOUD_MODEL_PATH_KEY, name),
          })
        })
      }

      console.log('llmModels changed', newModels)
      return newModels
    })

    const llmEmbeddingModels: Ref<LlmModel[]> = computed(() => {
      const llmEmbeddingTypeModels = models.models.filter((m) => m.type === 'embedding')
      console.log('llmEmbeddingTypeModels', llmEmbeddingTypeModels)

      // Find first embedding model for each backend (already in priority order from models.json)
      const firstEmbeddingByBackend = new Map<string, string>()
      for (const m of llmEmbeddingTypeModels) {
        const backendKey = m.backend as string
        if (backendKey && !firstEmbeddingByBackend.has(backendKey)) {
          firstEmbeddingByBackend.set(backendKey, m.name)
        }
      }

      const newEmbeddingModels: LlmModel[] = withPreferenceFlags(
        llmEmbeddingTypeModels.map((m) => {
          const selectedEmbeddingModelForType =
            selectedEmbeddingModels.value[m.backend as LlmBackend]
          const hasValidSelection = llmEmbeddingTypeModels.some(
            (model) => model.name === selectedEmbeddingModelForType,
          )
          const isFirstForBackend = m.name === firstEmbeddingByBackend.get(m.backend as string)

          return {
            name: m.name,
            type: m.backend as LlmBackend,
            downloaded: m.downloaded ?? false,
            active:
              m.name === selectedEmbeddingModelForType || (!hasValidSelection && isFirstForBackend),
          }
        }),
        // An embedding model's path key depends on its backend, which the mapped
        // shape carries as `type`.
        (m) => flagsForCatalogModel('embedding', m.type, m.name),
      )

      console.log('llmEmbeddingModels changed', newEmbeddingModels)
      return newEmbeddingModels
    })

    const runningOnOpenvinoNpu = computed(() => isNpuDevice(selectedDeviceFor('openVINO')?.id))

    /**
     * The Session's own inference devices, keyed by backend service name (the
     * whisper and kokoro sub-lists under `OVMS_STT_DEVICE_KEY` / `OVMS_TTS_DEVICE_KEY`). Absent entries inherit the
     * machine selection, which stays what a new Session starts with.
     */
    const sessionDevices = ref<Record<string, DeviceChoice>>({})

    function setSessionDevice(serviceName: string, choice: DeviceChoice): void {
      sessionDevices.value = { ...sessionDevices.value, [serviceName]: choice }
    }

    /** The Session's stored choice for a service, when it made one. */
    function sessionDeviceChoice(serviceName: string): DeviceChoice | undefined {
      return sessionDevices.value[serviceName]
    }

    /** What a bound dropdown shows: the Session's pick, else the machine selection. */
    function sessionDeviceDisplayId(serviceName: string): string | undefined {
      const info = backendServices.info.find((s) => s.serviceName === serviceName)
      const device = resolveSessionDevice(info?.devices ?? [], sessionDevices.value[serviceName])
      return device?.id
    }

    /** The same for the OpenVINO whisper sub-list, which keeps its own devices. */
    function sessionSttDeviceDisplayId(): string | undefined {
      const info = backendServices.info.find((s) => s.serviceName === 'openvino-backend')
      const device = resolveSessionDevice(
        info?.sttDevices ?? [],
        sessionDevices.value[OVMS_STT_DEVICE_KEY],
      )
      return device?.id
    }

    /** The same for the OpenVINO kokoro sub-list. */
    function sessionTtsDeviceDisplayId(): string | undefined {
      const info = backendServices.info.find((s) => s.serviceName === 'openvino-backend')
      const device = resolveSessionDevice(
        info?.ttsDevices ?? [],
        sessionDevices.value[OVMS_TTS_DEVICE_KEY],
      )
      return device?.id
    }

    /** The choice a turn's readiness ships, verified against the live device list. */
    function readinessDeviceChoice(serviceName: string): DeviceChoice | undefined {
      const info = backendServices.info.find((s) => s.serviceName === serviceName)
      const choice = sessionDevices.value[serviceName]
      if (!info || !choice) return undefined
      const device = resolveSessionDevice(info.devices, choice)
      // Fall back to the machine selection when the Session's device is gone,
      // so the turn launches instead of failing on a vanished id.
      return device && (device.id === choice.id || device.uuid === choice.uuid)
        ? { id: device.id, uuid: device.uuid }
        : undefined
    }

    const selectModel = (backend: LlmBackend, modelName: string) => {
      selectedModels.value[backend] = modelName
    }

    const selectEmbeddingModel = (backend: LlmBackend, modelName: string) => {
      selectedEmbeddingModels.value[backend] = modelName
    }

    /**
     * Forget a model that no longer exists, e.g. after its files were deleted in
     * Model Management. Leaving it selected would make the next chat turn try to
     * load weights that are gone; clearing it lets the usual "first available
     * model" fallback take over.
     */
    const clearSelectionOfModel = (modelName: string) => {
      for (const key of Object.keys(selectedModels.value) as LlmBackend[]) {
        if (selectedModels.value[key] === modelName) selectedModels.value[key] = null
      }
      for (const key of Object.keys(selectedEmbeddingModels.value) as LlmBackend[]) {
        if (selectedEmbeddingModels.value[key] === modelName) {
          selectedEmbeddingModels.value[key] = null
        }
      }
    }

    // Get the selected device for a backend, defaulting to the active one. The
    // vRAM estimator asks about `llamaCPP` whatever is active, because it only
    // ever judges GGUF models. A Session-owned device wins over the machine's.
    const selectedDeviceFor = (which: LlmBackend = backend.value): InferenceDevice | undefined => {
      const serviceName = backendToService[which]
      if (!serviceName) return undefined
      const serviceInfo = backendServices.info.find((s) => s.serviceName === serviceName)
      if (!serviceInfo) return undefined
      return resolveSessionDevice(serviceInfo.devices, sessionDevices.value[serviceName])
    }

    const selectedDevice = (): InferenceDevice | undefined => selectedDeviceFor()

    const getCurrentDeviceId = (): string | null => selectedDevice()?.id ?? null

    const getCurrentDeviceName = (): string | null => selectedDevice()?.name ?? null

    const getDeviceNameForBackend = (which: LlmBackend): string | null =>
      selectedDeviceFor(which)?.name ?? null

    const backendToAipgModelType = {
      openVINO: 'openvinoLLM',
      llamaCPP: 'ggufLLM',
    } as const

    const activeModel: Ref<string | undefined> = computed(() => {
      const newActiveModel = llmModels.value
        .filter((m) => m.type === backend.value)
        .find((m) => m.active)?.name
      console.log('activeModel changed', newActiveModel)
      return newActiveModel
    })
    // The local backend used to compute RAG embeddings. For a local chat backend
    // this is the chat backend itself. In Cloud Mode the chat LLM is remote and
    // cannot embed, so fall back to a local backend that has an embedding model —
    // preferring one whose service is already set up. This lets documents be
    // embedded/retrieved locally while chatting with a remote model.
    const localEmbeddingBackends = ['llamaCPP', 'openVINO'] as const
    const embeddingBackend = computed<Exclude<LlmBackend, 'cloud'>>(() => {
      if (backend.value !== 'cloud') return backend.value
      const hasEmbeddingModel = (b: Exclude<LlmBackend, 'cloud'>) =>
        llmEmbeddingModels.value.some((m) => m.type === b)
      const isSetUp = (b: Exclude<LlmBackend, 'cloud'>) =>
        backendServices.info.find((s) => s.serviceName === backendToService[b])?.isSetUp === true
      return (
        localEmbeddingBackends.find((b) => isSetUp(b) && hasEmbeddingModel(b)) ??
        localEmbeddingBackends.find((b) => hasEmbeddingModel(b)) ??
        localEmbeddingBackends.find((b) => isSetUp(b)) ??
        'llamaCPP'
      )
    })

    const activeEmbeddingModel: Ref<string | undefined> = computed(() => {
      const newActiveEmbeddingModel = llmEmbeddingModels.value
        .filter((m) => m.type === embeddingBackend.value)
        .find((m) => m.active)?.name
      console.log('activeEmbeddingModel changed', newActiveEmbeddingModel)
      return newActiveEmbeddingModel
    })

    const contextSizeSettingSupported = computed(() =>
      contextSizeSupportedFor(backend.value, runningOnOpenvinoNpu.value),
    )

    // OpenVINO on GPU uses a dynamic KV cache: the effective context size is
    // determined at runtime based on available VRAM rather than a fixed setting.
    const contextSizeIsDynamic = computed(
      () => backend.value === 'openVINO' && !runningOnOpenvinoNpu.value,
    )

    // Backend preparation computed properties
    const needsBackendPreparation = computed(() => {
      const currentModel = activeModel.value
      const currentContext = contextSize.value
      const currentBackend = backend.value

      const lastModel = backendReadinessState.lastUsedModel[currentBackend]
      const lastContext = backendReadinessState.lastUsedContextSize[currentBackend]

      return (
        currentModel !== lastModel ||
        (contextSizeSettingSupported.value && currentContext !== lastContext)
      )
    })

    const preparationReason = computed(
      (): 'model-change' | 'context-change' | 'backend-switch' | null => {
        if (!backendReadinessState.isPreparingBackend) return null

        const currentModel = activeModel.value
        const currentContext = contextSize.value
        const currentBackend = backend.value

        const lastModel = backendReadinessState.lastUsedModel[currentBackend]
        const lastContext = backendReadinessState.lastUsedContextSize[currentBackend]

        if (currentModel !== lastModel) return 'model-change'
        if (contextSizeSettingSupported.value && currentContext !== lastContext)
          return 'context-change'
        return 'backend-switch'
      },
    )

    const preparationMessage = computed(() => {
      const reason = preparationReason.value
      const currentBackend = backend.value

      switch (reason) {
        case 'model-change':
          return `Loading ${activeModel.value} model...`
        case 'context-change':
          return `Adjusting context size to ${contextSize.value}...`
        case 'backend-switch':
          return `Preparing ${textInferenceBackendDisplayName[currentBackend]} backend...`
        default:
          // Fallback for when needsBackendPreparation is false but we still show loading
          return `Preparing ${textInferenceBackendDisplayName[currentBackend]} backend...`
      }
    })

    const metricsEnabled = ref(true)
    const aipgToolsEnabled = ref(true)
    // "Speak replies": read a reply aloud when the user's input was speech. Edited on
    // the Text To Speech tool row (SettingsBuiltinTools) and stored per chat preset
    // like the other tool settings, so it applies to whichever preset is active.
    // Off until the user turns it on; see `speakRepliesAllowed`.
    const speakReplies = ref(false)
    const mcpToolsEnabled = ref(true)
    // Opt-in: empty until the user ticks servers in the Attributes tab.
    const mcpServerIds = ref<string[]>([])
    // Route the heavy media tools (comfyUI + comfyUiImageEdit) through the
    // nested media specialist agent: the parent model sees one thin `media`
    // tool instead of the full workflow catalog/schemas. In Agent Mode,
    // flipping this changes the Pi tool set and therefore starts a new Pi
    // session on the next turn.
    const toolDelegationEnabled = ref(true)
    // Whether the model should think before answering. Only meaningful for models
    // whose template honors `enable_thinking` (see modelSupportsThinkingToggle);
    // the value is injected as chat_template_kwargs.enable_thinking at inference.
    const thinkingEnabled = ref(true)
    // MTP draft length (`num_assistant_tokens`) for OpenVINO models that ship the graph.
    const numAssistantTokens = ref(OVMS_MTP_ASSISTANT_TOKENS)

    // Per-built-in-tool enablement overrides (by tool name). Most built-in tools
    // default on; opt-in/privacy-sensitive tools (captureScreenshot) default off.
    // Persisted per chat preset via settingsPerPreset, like the per-workflow map
    // below: Chat and Agent Mode share these refs, so a global would let one
    // surface's tool choice disarm the other's.
    const builtinToolEnablement = ref<Record<string, boolean>>({})
    // The global map an older build persisted, kept in memory as the fallback for
    // presets whose settings were never saved and so could not be seeded on
    // hydration (see migrateGlobalToolEnablement).
    const legacyToolEnablement = ref<ToolEnablement | null>(null)
    // The single desktop window captureScreenshot is bound to. The screenshot
    // tool can only ever capture this user-selected window.
    const screenshotWindow = ref<ScreenshotWindow | null>(null)

    function isBuiltinToolEnabled(toolName: string): boolean {
      return isToolEnabled(builtinToolEnablement.value, toolName, {
        onNpu: runningOnOpenvinoNpu.value && activePreset.value?.agentPreset === true,
      })
    }

    function setBuiltinToolEnabled(toolName: string, enabled: boolean): void {
      builtinToolEnablement.value = { ...builtinToolEnablement.value, [toolName]: enabled }
    }

    /**
     * Carry a pre-per-preset global tool enablement into each preset's settings,
     * so an upgrade keeps the tools the user had turned off. Run once on
     * hydration, with the raw persisted state the plugin read.
     */
    function migrateGlobalToolEnablement(rawPersistedState: string | null): void {
      const legacy = readLegacyToolEnablement(rawPersistedState)
      if (!legacy) return
      legacyToolEnablement.value = legacy
      settingsPerPreset.value = seedToolEnablementPerPreset(settingsPerPreset.value, legacy)
    }

    /**
     * Whether replies may be spoken for the active preset: its "Speak replies" toggle
     * and tools must be on, and the Text To Speech tool (which supplies the voice) must
     * be enabled — that is what the toggle rides on in the UI.
     */
    function speakRepliesAllowed(): boolean {
      // Not the NPU default: speaking replies costs the prompt nothing.
      if (!isToolEnabled(builtinToolEnablement.value, 'synthesizeTextToSpeech')) return false
      return aipgToolsEnabled.value && speakReplies.value
    }

    /** Stored settings for a preset, by exact key or the first of its variants. */
    function findSettingsForPreset(presetName: string): Record<string, unknown> | undefined {
      const exact = settingsPerPreset.value[presetName]
      if (exact) return exact
      const variantKey = Object.keys(settingsPerPreset.value).find((key) =>
        key.startsWith(`${presetName}:`),
      )
      return variantKey ? settingsPerPreset.value[variantKey] : undefined
    }

    // Per-workflow (ComfyUI preset) enablement for preset-backed built-in tools
    // (Generate media, Edit images), keyed by preset name. Default true so all
    // workflows stay exposed to the model unless explicitly disabled. Persisted
    // per chat preset via settingsPerPreset (see the save watcher / loader).
    const builtinToolPresetEnablement = ref<Record<string, boolean>>({})

    function isWorkflowPresetEnabled(presetName: string): boolean {
      return isWorkflowEnabled(builtinToolPresetEnablement.value, presetName)
    }

    function setWorkflowPresetEnabled(presetName: string, enabled: boolean): void {
      builtinToolPresetEnablement.value = {
        ...builtinToolPresetEnablement.value,
        [presetName]: enabled,
      }
    }

    // Default preset per built-in-tool slot, keyed by "<toolName>:<mediaType>"
    // (e.g. "comfyUI:image", "comfyUiImageEdit:video"). Lets the user pick which
    // workflow the assistant reaches for by default per use case. Persisted per
    // chat preset via settingsPerPreset (mirrors builtinToolPresetEnablement).
    const builtinToolDefaultPresets = ref<Record<string, string>>({})

    // Callers pass the enabled candidates, so this can never return a disabled preset.
    function getDefaultWorkflow(key: string, availableNames: string[]): string | null {
      return resolveDefaultWorkflow(builtinToolDefaultPresets.value, key, availableNames)
    }

    function setDefaultWorkflow(key: string, presetName: string): void {
      builtinToolDefaultPresets.value = {
        ...builtinToolDefaultPresets.value,
        [key]: presetName,
      }
    }

    const maxTokens = ref<number>(1024)
    // The size actually allocated: `requestedContextSize` bounded by the active model's
    // ceiling (and the KM floor, where that applies).
    const contextSize = ref<number>(8192)
    // The size asked for, kept unbounded so the bounds can be re-applied from scratch
    // whenever they move. See PhisonKmRagDeps.requestedContextSize for why the bounded
    // value alone is not enough to hold on to.
    const requestedContextSize = ref<number>(8192)
    // True once the context box has been committed by hand. Until then a Phison
    // preset stuck on the KM floor (the box used to reject keystrokes) adopts the
    // preset's context size instead of keeping that floor.
    const contextSizeEdited = ref(false)
    function markContextSizeEdited() {
      contextSizeEdited.value = true
    }
    const DEFAULT_TEMPERATURE = 0.7
    const temperature = ref<number>(DEFAULT_TEMPERATURE)
    // The recommendation we last wrote into `temperature` / `reasoningEffort`.
    // A setting still equal to what we wrote counts as untouched and may be
    // replaced when the model or the thinking mode changes; anything else is the
    // user's choice. Persisted per preset alongside the settings themselves.
    const temperatureFromModel = ref<number | undefined>(undefined)
    // Depth of the reasoning trace for templates that read `reasoning_effort`
    // (Qwen3.8). Undefined until a model that supports it is active.
    const reasoningEffort = ref<ReasoningEffort | undefined>(undefined)
    const reasoningEffortFromModel = ref<ReasoningEffort | undefined>(undefined)

    const knownReasoningEffort = (value: unknown): ReasoningEffort | undefined =>
      reasoningEfforts.includes(value as ReasoningEffort) ? (value as ReasoningEffort) : undefined

    // Get max context size from current model
    const maxContextSizeFromModel = computed(() => {
      const currentModel = llmModels.value
        .filter((m) => m.type === backend.value)
        .find((m) => m.active)
      return currentModel?.maxContextSize
    })

    // The window the current turn actually gets, i.e. the denominator of the
    // context gauge. `contextSize` is what we ask a local backend to allocate, so
    // it only speaks for the window when the backend is ours: OpenVINO on GPU
    // sizes it at runtime, and a cloud provider's window comes from its
    // /v1/models `context_length`.
    const effectiveContextWindow = computed(() => {
      if (contextSizeIsDynamic.value) return maxContextSizeFromModel.value ?? 0
      if (backend.value === 'cloud') return maxContextSizeFromModel.value ?? contextSize.value
      // OVMS is started with a capped --max_prompt_len on NPU, so a larger
      // setting is not what the turn gets there.
      if (runningOnOpenvinoNpu.value) return npuPromptLen(contextSize.value)
      return contextSize.value
    })

    /**
     * `maxTokens` bounded by what the window can actually hold — the value to send as
     * `max_output_tokens`, in place of the raw setting. See `boundMaxOutputTokens`.
     */
    const effectiveMaxTokens = computed(() =>
      boundMaxOutputTokens(maxTokens.value, effectiveContextWindow.value),
    )

    // Check if the active model supports tool calling
    const modelSupportsToolCalling = computed(() => {
      const currentModel = llmModels.value
        .filter((m) => m.type === backend.value)
        .find((m) => m.active)
      return currentModel?.supportsToolCalling === true
    })

    // Check if the active model supports vision
    const modelSupportsVision = computed(() => {
      const currentModel = llmModels.value
        .filter((m) => m.type === backend.value)
        .find((m) => m.active)
      return currentModel?.supportsVision === true
    })

    // Check if the active model supports toggling thinking on/off (Qwen3 family, gemma4)
    const modelSupportsThinkingToggle = computed(() =>
      supportsThinkingToggleFor(
        llmModels.value,
        backend.value,
        llmModels.value.find((m) => m.type === backend.value && m.active)?.name,
      ),
    )

    // ── Per-model recommended inference settings ────────────────────────────
    //
    // A catalog entry may carry the sampling the model's publisher recommends
    // (models.json `inferenceDefaults`). Hybrid-thinking models want different
    // numbers per mode, so the profile is resolved against the thinking state
    // and re-resolved whenever either side changes.

    const activeLlmModel = computed(() =>
      llmModels.value.filter((m) => m.type === backend.value).find((m) => m.active),
    )

    const modelSupportsMtp = computed(
      () =>
        backend.value === 'openVINO' &&
        !runningOnOpenvinoNpu.value &&
        activeLlmModel.value?.enableMtp === true,
    )

    // Whether the next turn reasons. The toggle only speaks for models whose
    // template honors it; for the rest the model's own nature decides.
    const thinkingActive = computed(() =>
      modelSupportsThinkingToggle.value
        ? thinkingEnabled.value
        : activeLlmModel.value?.supportsReasoning === true,
    )

    // Whether the active cloud model may be asked to think: the strict gate
    // (advertised / GLM id / manual override — see lib/cloudReasoning), not the
    // loose `supportsReasoning` the catalog assumes for a silent provider.
    const modelSupportsCloudReasoning = computed(
      () => backend.value === 'cloud' && activeLlmModel.value?.cloudReasoningCapable === true,
    )

    // Whether the next cloud turn asks the model to think. The cloud twin of
    // `thinkingActive`: remote reasoning rides the request body in the
    // provider's own dialect (lib/cloudReasoning), not a chat-template kwarg.
    const cloudReasoningActive = computed(
      () => modelSupportsCloudReasoning.value && thinkingEnabled.value,
    )

    // The resolved off-selection for a cloud turn — only meaningful on a cloud
    // row with the strict gate's word that there is something to switch off.
    const cloudThinkingOff = computed<CloudThinkingOffSelection | undefined>(() =>
      backend.value === 'cloud' ? activeLlmModel.value?.cloudThinkingOff : undefined,
    )

    // The ask direction's learned state, from the same cloud row.
    const cloudThinkingAskRejected = computed(
      () => backend.value === 'cloud' && activeLlmModel.value?.cloudThinkingAskRejected === true,
    )

    const recommendedSampling = computed(() =>
      resolveSampling(activeLlmModel.value?.inferenceDefaults, thinkingActive.value),
    )

    // The sampling fields to put on the request body. Cloud providers reject
    // parameters they do not model, and only local backends run the very model
    // the recommendation was written for, so remote turns get nothing.
    const samplingRequestBody = computed<Record<string, number>>(() => {
      if (backend.value === 'cloud') return {}
      const body = toRequestBody(recommendedSampling.value, backend.value)
      if (backend.value !== 'openVINO') return body
      // Main drops this when the launch did not arm MTP, so the first turn after
      // a model load still carries the user's value.
      return { ...body, ...ovmsMtpRequestFields(modelSupportsMtp.value, numAssistantTokens.value) }
    })

    // A model that recommends an effort is one whose template reads it.
    const modelReasoningEffort = computed(() =>
      recommendedReasoningEffort(activeLlmModel.value?.inferenceDefaults),
    )
    const modelSupportsReasoningEffort = computed(() => modelReasoningEffort.value !== undefined)
    const effectiveReasoningEffort = computed(() =>
      modelSupportsReasoningEffort.value
        ? (reasoningEffort.value ?? modelReasoningEffort.value)
        : undefined,
    )

    /**
     * Adopt what the active model recommends. Only settings still holding the
     * value we last wrote are replaced, so a temperature the preset declares or
     * the user dialled in survives a model switch or a flip of the thinking
     * toggle. Presets that predate this mechanism have no recorded default;
     * their temperature is adoptable only while it is the app's own default.
     */
    function applyModelInferenceDefaults(): void {
      const recommendedTemperature = recommendedSampling.value.temperature
      if (
        recommendedTemperature !== undefined &&
        activePreset.value?.temperature === undefined &&
        isAdoptable(temperature.value, temperatureFromModel.value, DEFAULT_TEMPERATURE)
      ) {
        temperature.value = recommendedTemperature
        temperatureFromModel.value = recommendedTemperature
      }

      if (
        modelReasoningEffort.value !== undefined &&
        isAdoptable(reasoningEffort.value, reasoningEffortFromModel.value)
      ) {
        reasoningEffort.value = modelReasoningEffort.value
        reasoningEffortFromModel.value = modelReasoningEffort.value
      }
    }

    watch([() => activeLlmModel.value?.name, thinkingActive], applyModelInferenceDefaults)

    // Check if the active preset requires tool calling
    const presetRequiresToolCalling = computed(() => {
      return activePreset.value?.requiresToolCalling === true
    })

    // Determine if RAG will be used - single source of truth
    const willUseRag = computed(() => {
      const hasCheckedDocuments = ragList.value.some((item) => item.isChecked)
      const presetEnablesRag = activePreset.value?.enableRAG === true
      return hasCheckedDocuments && presetEnablesRag
    })

    watch(
      [
        selectionMemoryPaused,
        backend,
        activeModel,
        activeEmbeddingModel,
        willUseRag,
        contextSize,
        () => activeLlmModel.value?.llamaCppArgs,
      ],
      () => {
        if (typeof window === 'undefined' || selectionMemoryPaused.value > 0) return
        const selection = chatBackendSelectionLoad({
          backend: backend.value,
          llmModelName: activeModel.value,
          embeddingModelName: activeEmbeddingModel.value,
          willUseRag: willUseRag.value,
          contextSize: contextSize.value,
          llamaCppArgs: activeLlmModel.value?.llamaCppArgs,
        })
        if (selection.kind !== 'local') return
        const remember = window.electronAPI?.rememberChatBackendLoad
        if (!remember) return
        void remember(selection.load).catch((error: unknown) => {
          console.warn('Could not remember chat backend selection:', error)
        })
      },
    )

    // Phison KM RAG state (retrieval-mode toggle, availability gating, context-size
    // floor/stash) lives in its own module — see aidaptiv-km-rag-review-scope.md §W1.
    // getActivePreset/isLoadingSettings are passed as thunks rather than direct
    // values because this call sits above where `isLoadingSettings` (a `let`
    // near the persistence watchers) is declared in this same setup() function —
    // reading it eagerly here would throw ("used before initialization"). The
    // thunks are only invoked lazily, inside computed/watch callbacks that run
    // well after setup() has finished. `activePreset` is declared at the top of
    // setup so the `willUseRag` watch can evaluate it during store creation.
    const {
      ragMode,
      stashedStandardContextSize,
      phisonSsdPresent,
      kmContextFloorReachable,
      phisonKmAvailable,
      isPhisonKmRag,
      enforceKmContextFloor,
      contextSizeAdjust,
      kmWarmupStatus,
      kmWarmupBlocking,
      indexWithKmWarmup,
      cancelKmWarmup,
    } = createPhisonKmRag({
      contextSize,
      requestedContextSize,
      maxContextSizeFromModel,
      getActivePreset: () => activePreset.value,
      backend,
      backendServices,
      isLoadingSettings: () => isLoadingSettings,
      warmup: {
        ragList,
        activeModel: () => activeModel.value,
        warmupModel: () => {
          const { modelId, chatTemplateKwargs, readiness } = buildChatModelConfig()
          return { modelId, chatTemplateKwargs, readiness }
        },
        embeddingModel: () => activeEmbeddingModel.value,
        embeddingService: () => backendToService[embeddingBackend.value],
        ensureModels: () => ensureKmWarmupModels(),
        onDone: () => toast.success(i18nState.KM_WARMUP_DONE),
        onFailed: (cause) =>
          errors.report(
            createAppError({
              category: 'inference',
              code: 'inference/km-warmup-failed',
              severity: 'warning',
              surface: 'toast',
              userMessage: i18nState.KM_WARMUP_FAILED,
              technicalMessage: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
          ),
      },
    })

    // Per-preset settings persistence
    const settingsPerPreset = ref<Record<string, Record<string, unknown>>>({})

    // Step 8 (§6.1): the per-preset settings are kernel-owned preferences
    // (preferences.json). The Pinia key still persists the rest of the pick,
    // so the one-shot upload only slims this field out of it.
    const settingsPrefs = makeFileBackedPreference({
      section: 'textInference',
      refs: { settingsPerPreset },
      legacyKey: 'textInference',
      legacySlim: true,
    })
    if (import.meta.hot) import.meta.hot.dispose(() => settingsPrefs.dispose())

    // Step 8 (§6.1): the RAG document list is app data — the full split text
    // of everything the user indexed — so it lives in its own kernel-owned
    // file (rag/documents.json), not the preferences file. The pinia key
    // keeps the non-RAG fields, so this half also only slims its field out.
    // No payload transform: mergedGroups has been boundary-only for a while,
    // so persisting splitDB alongside it is safe (the old serializer note).
    const ragApi: FileBackedPreferencesApi = {
      read: async () => {
        const r = await window.electronAPI.ragDocuments.read()
        if (!r.success) return { success: false as const, error: r.error }
        // An absent file is the "never migrated" state; a failed read
        // (success false) never is.
        return r.section === null
          ? { success: true as const, sections: {} }
          : { success: true as const, sections: { textInference: r.section } }
      },
      migrate: (_section, payload) => window.electronAPI.ragDocuments.migrate(payload),
      write: (_section, value) => window.electronAPI.ragDocuments.write(value),
    }
    const ragPrefs = makeFileBackedPreference({
      section: 'textInference',
      refs: { ragList },
      legacyKey: 'textInference',
      legacySlim: true,
      api: ragApi,
      errorScope: 'rag-documents',
    })
    if (import.meta.hot) import.meta.hot.dispose(() => ragPrefs.dispose())

    async function init(): Promise<void> {
      await settingsPrefs.init()
      // Settings are stored per preset name, which a renamed preset no longer
      // has — the same fix that used to live in pinia afterHydrate.
      migrateRenamedPresetSettings()
      // The old global tool map is not a section field; seed it into the
      // hydrated per-preset settings from the leftover captured at setup.
      migrateGlobalToolEnablement(settingsPrefs.legacyRaw)
      // A first-use bag's device seed reads the stored default GPU
      // synchronously, so hydrate it before the first settings load below.
      await hydrateStoredPreferredDevice()
      // The catalog-ready watch can fire before this hydrate (preset files
      // load during conversations/media init) and would otherwise apply
      // defaults from an empty map, then never reload.
      loadSettingsForActivePreset()
      // The rag half of the same shared legacy key runs strictly after the
      // settings half: interleaved read-modify-write slims can resurrect what
      // the other removed (§8.2).
      await ragPrefs.init()
      // The activeKey→selection watch below ran immediate at store setup,
      // against the pre-hydration list; re-apply it so the resumed thread's
      // selection wins over whatever isChecked the file carried.
      syncRagSelectionForActiveKey()
    }

    const localBackendUrl = computed(
      () =>
        backendServices.info.find((item) => item.serviceName === backendToService[backend.value])
          ?.baseUrl,
    )

    const currentBackendUrl = computed(() => {
      if (backend.value === 'cloud') {
        return cloudMode.activeProviderBaseUrl
      }
      return localBackendUrl.value
    })

    async function getDownloadParamsForCurrentModelIfRequired(
      type: 'llm' | 'embedding',
      options: { needsVision?: boolean } = {},
    ) {
      // Cloud Mode chat LLMs are served remotely — nothing to download. Embedding
      // models, however, run on a LOCAL backend even in Cloud Mode (see
      // embeddingBackend), so an embedding download can still be required.
      if (backend.value === 'cloud' && type === 'llm') return []
      if (type === 'llm') {
        // The chat backend, never 'cloud' here.
        const localBackend = backend.value as Exclude<LlmBackend, 'cloud'>
        return getMissingLlmModels(localBackend, activeModel.value, options)
      }
      // Resolved against the (possibly local-fallback) embedding backend.
      const model = activeEmbeddingModel.value
      if (!model) return []
      const checkedModels = await models.checkModelAlreadyLoaded([
        {
          repo_id: model,
          type: 'embedding',
          backend: backendToAipgBackendName[embeddingBackend.value],
        },
      ])
      return checkedModels.filter((m) => !m.already_loaded)
    }

    /** `model` on `localBackend`, and its projector when the turn needs vision, if not on disk. */
    async function getMissingLlmModels(
      localBackend: Exclude<LlmBackend, 'cloud'>,
      model: string | undefined,
      options: { needsVision?: boolean } = {},
    ) {
      if (!model) return []
      const checkedModels = await models.checkModelAlreadyLoaded(
        llmModelRefs(localBackend, model, options),
      )
      return checkedModels.filter((m) => !m.already_loaded)
    }

    /** The files a turn on `model` loads: the model, and its projector when it needs vision. */
    function llmModelRefs(
      localBackend: Exclude<LlmBackend, 'cloud'>,
      model: string,
      options: { needsVision?: boolean } = {},
    ) {
      const backendName = backendToAipgBackendName[localBackend]
      const modelType = backendToAipgModelType[localBackend]
      const checkList = [{ repo_id: model, type: modelType, backend: backendName }]
      // A text turn runs without the projector (llama.cpp only passes --mmproj when
      // the file is beside the model), so asking for it would be a gigabyte the
      // turn does not use — and on a Channel, a download question
      // nobody expected.
      const mmproj = llmModels.value.find(
        (m) => m.type === localBackend && m.name === model,
      )?.mmproj
      if (options.needsVision && mmproj) {
        checkList.push({ repo_id: mmproj, type: modelType, backend: backendName })
      }
      return checkList
    }

    function toggleMetrics() {
      metricsEnabled.value = !metricsEnabled.value
    }

    const fontSizeIndex = ref<number>(1)
    const fontSizes = [
      'text-xs',
      'text-sm',
      'text-base',
      'text-lg',
      'text-xl',
      'text-2xl',
      'text-3xl',
      'text-4xl',
      'text-5xl',
      'text-6xl',
      'text-7xl',
      'text-8xl',
      'text-9xl',
    ]
    const iconSizes = [
      'size-[40px]',
      'size-[42px]',
      'size-[44px]',
      'size-[46px]',
      'size-[48px]',
      'size-[50px]',
      'size-[52px]',
      'size-[54px]',
      'size-[56px]',
      'size-[58px]',
      'size-[60px]',
      'size-[62px]',
      'size-[64px]',
    ]

    const fontSizeClass = computed(() => fontSizes[fontSizeIndex.value])
    const nameSizeClass = computed(() => fontSizes[Math.max(fontSizeIndex.value - 2, 0)])
    const iconSizeClass = computed(() => iconSizes[fontSizeIndex.value])
    const isMaxSize = computed(() => fontSizeIndex.value >= fontSizes.length - 1)
    const isMinSize = computed(() => fontSizeIndex.value <= 0)

    function increaseFontSize() {
      if (!isMaxSize.value) {
        fontSizeIndex.value++
      }
    }

    function decreaseFontSize() {
      if (!isMinSize.value) {
        fontSizeIndex.value--
      }
    }

    /** Indexes one document and returns the list's entry for it, new or already there. */
    function addDocumentToRagList(document: IndexedDocument): Promise<IndexedDocument> {
      return indexWithKmWarmup((phisonKmConfig) => indexDocument(document, phisonKmConfig))
    }

    async function indexDocument(
      document: IndexedDocument,
      phisonKmConfig?: PhisonKmIngestConfig,
    ): Promise<IndexedDocument> {
      const langchainDocument: IndexedDocument = await window.electronAPI.addDocumentToRAGList(
        document,
        phisonKmConfig,
      )

      // mergedGroups is now boundary-only ({groupId, startChunkIdx, endChunkIdx}, ~50
      // bytes/group) — it no longer duplicates the document text, so it's safe to
      // persist directly alongside splitDB. No stripping, no custom serializer needed.
      const existing = ragList.value.find((item) => item.hash === langchainDocument.hash)
      if (existing) {
        // Same content (by hash) is already indexed. Don't duplicate, but honor
        // an explicit request to enable it (e.g. an attached document
        // stub arrives with isChecked: true) so re-sending a file the user
        // already has makes it usable instead of silently no-op'ing.
        if (langchainDocument.isChecked) {
          existing.isChecked = true
          persistActiveRagSelection()
        }
        // Indexed before KM was on: adopt the groups this pass built, with the chunks they index.
        if (!existing.mergedGroups?.length && langchainDocument.mergedGroups?.length) {
          existing.splitDB = langchainDocument.splitDB
          existing.mergedGroups = langchainDocument.mergedGroups
          existing.mergedGroupsMeta = langchainDocument.mergedGroupsMeta
        }
        return existing
      }
      ragList.value.push(langchainDocument)
      if (langchainDocument.isChecked) {
        persistActiveRagSelection()
      }
      return langchainDocument
    }

    async function embedInputUsingRag(prompt: string, useGroupRetrieval: boolean = false) {
      const checkedRagList = ragList.value
        .filter((item) => item.isChecked)
        .map((doc) => JSON.parse(JSON.stringify(doc)))
      if (checkedRagList.length === 0) {
        throw new Error('No documents selected')
      }
      if (!activeEmbeddingModel.value) {
        throw new Error('No embedding model selected')
      }

      // Embeddings always run on a LOCAL backend's embedding server (its own
      // port), even in Cloud Mode where the chat LLM is remote. Resolve that
      // server's URL from the embedding backend rather than the chat backend.
      const serviceName = backendToService[embeddingBackend.value]
      const embeddingUrlResult = await window.electronAPI.getEmbeddingServerUrl(serviceName)
      if (!embeddingUrlResult.success) {
        throw new Error(embeddingUrlResult.error)
      }
      const backendBaseUrl = embeddingUrlResult.url

      const newEmbedInquiry: EmbedInquiry = {
        prompt: prompt,
        ragList: checkedRagList,
        backendBaseUrl: backendBaseUrl,
        embeddingModel: activeEmbeddingModel.value,
        maxResults: runningOnOpenvinoNpu.value ? 2 : 8,
        useGroupRetrieval,
        // Per-document retrieval: each document contributes its top chunks independently.
        perDocResults: runningOnOpenvinoNpu.value ? 1 : 5,
      }
      console.log('trying to request rag for', { newEmbedInquiry, ragList: ragList.value })
      const response = await window.electronAPI.embedInputUsingRag(newEmbedInquiry)
      return response
    }

    /**
     * Mirror the active conversation's RAG selection into the shared library's
     * live `isChecked` flags. Called whenever the active conversation changes so
     * the UI + inference path (which all read `isChecked`) reflect the thread's
     * own selection. A conversation with no stored selection (e.g. a brand-new
     * one) ends up with everything unchecked.
     */
    function syncRagSelectionForActiveKey() {
      const enabled = new Set(conversations.getThreadRagHashes(conversations.activeKey))
      ragList.value.forEach((item) => (item.isChecked = enabled.has(item.hash)))
    }

    /** Persist the current live selection back onto the active conversation. */
    function persistActiveRagSelection() {
      if (!conversations.activeKey) return
      conversations.setThreadRagHashes(
        conversations.activeKey,
        ragList.value.filter((item) => item.isChecked).map((item) => item.hash),
      )
    }

    function updateFileCheckStatus(hash: string, isChecked: boolean) {
      const index = ragList.value.findIndex((item) => item.hash === hash)
      if (index !== -1) {
        ragList.value[index].isChecked = isChecked
      }
      persistActiveRagSelection()
    }

    function deleteFile(hash: string) {
      const index = ragList.value.findIndex((item) => item.hash === hash)
      if (index !== -1) {
        ragList.value.splice(index, 1)
      }
      persistActiveRagSelection()
    }

    function checkAllFiles() {
      ragList.value.forEach((item) => (item.isChecked = true))
      persistActiveRagSelection()
    }

    function uncheckAllFiles() {
      ragList.value.forEach((item) => (item.isChecked = false))
      persistActiveRagSelection()
    }

    function deleteAllFiles() {
      ragList.value.length = 0
      persistActiveRagSelection()
    }

    // Backend preparation methods
    function startBackendPreparation() {
      backendReadinessState.isPreparingBackend = true
      // Surface backend/model start as an activity on the active chat turn so the
      // user sees "Loading <model>…" / "Preparing <backend> backend…" instead of
      // a silent wait. (preparationMessage reflects the current reason.)
      if (backendPrepActivityId) activities.end(backendPrepActivityId)
      backendPrepActivityId = activities.begin({
        category: 'backend',
        label: preparationMessage.value,
        scope: { kind: 'chat', conversationKey: conversations.activeKey },
      })
    }

    function completeBackendPreparation() {
      backendReadinessState.isPreparingBackend = false
      if (backendPrepActivityId) {
        activities.end(backendPrepActivityId)
        backendPrepActivityId = null
      }
      updateLastUsedConfig()
    }

    function updateLastUsedConfig() {
      const currentBackend = backend.value
      backendReadinessState.lastUsedModel[currentBackend] = activeModel.value ?? null
      backendReadinessState.lastUsedContextSize[currentBackend] = contextSize.value
    }

    function notifyOvmsMtpStale(): void {
      const modelRepoId = backendServices.info.find(
        (service) => service.serviceName === 'openvino-backend',
      )?.ovmsMtpStaleModel
      if (!claimOvmsMtpStaleNotice(modelRepoId, localStorage)) return
      const message = (i18nState.OVMS_MTP_STALE_MODEL ?? '').replace('{model}', modelRepoId ?? '')
      notify(message, () => {
        uiStore.openModelLibrary()
      })
    }

    async function ensureBackendReadiness(options?: { remember?: boolean }): Promise<void> {
      // Cloud Mode has no local subprocess and no model to (re)load — the
      // remote provider is always "ready".
      if (backend.value === 'cloud') return
      if (backend.value === 'llamaCPP' || backend.value === 'openVINO') {
        const serviceName = backendToService[backend.value]
        const llmModelName = activeModel.value
        const embeddingModelName = activeEmbeddingModel.value

        if (!llmModelName) {
          throw new Error('No active LLM model selected')
        }

        const embeddingModelToSend = willUseRag.value ? embeddingModelName : undefined

        if (willUseRag.value && !embeddingModelName) {
          throw new Error('No embedding model selected but RAG documents are enabled')
        }

        try {
          // The GPU-window admission is the orchestrator's (step 7). Keep
          // Models Loaded skips that wait — the 6th IPC arg is skipGpuAdmission,
          // not an inverted stopImageServer.
          await backendServices.ensureBackendReadiness(
            serviceName,
            llmModelName,
            embeddingModelToSend,
            contextSize.value,
            // Only llama.cpp reads these; OVMS MTP is `--draft_model_path`, decided
            // in the main process from the catalog's `enableMtp` flag.
            backend.value === 'llamaCPP' ? activeLlmModel.value?.llamaCppArgs : undefined,
            skipGpuAdmissionFromKeepModelsLoaded(developerSettings.keepModelsLoaded),
            { ...options, device: readinessDeviceChoice(serviceName) },
          )
          if (backend.value === 'openVINO') notifyOvmsMtpStale()
        } catch (error) {
          // Surface model-load failures (e.g. out of memory for the chosen
          // context size) to the user. This is the single chokepoint for both
          // the chat-send path and direct backend restarts, so the toast fires
          // regardless of what triggered the (re)load.
          toast.error(error instanceof Error ? error.message : String(error))
          throw error
        }
      }
    }

    async function checkModelAvailability(
      options: { needsVision?: boolean; conversationKey?: string } = {},
    ) {
      // ToDo: the path for embedding downloads must be corrected and BAAI/bge-large-zh-v1.5 was accidentally downloaded to the wrong place
      const requiredModelDownloads = await getDownloadParamsForCurrentModelIfRequired(
        'llm',
        options,
      )
      if (willUseRag.value) {
        const requiredEmbeddingModelDownloads =
          await getDownloadParamsForCurrentModelIfRequired('embedding')
        requiredModelDownloads.push(...requiredEmbeddingModelDownloads)
      }

      // Deduplicate download list by repo_id to prevent the same model from appearing multiple times
      const uniqueDownloads = requiredModelDownloads.filter(
        (download, index, self) => index === self.findIndex((d) => d.repo_id === download.repo_id),
      )

      if (uniqueDownloads.length === 0) return
      // The permissions layer owns the prompt: the download modal, or the
      // Channel when a remote turn is active.
      await requestDownload(uniqueDownloads, { conversationKey: options.conversationKey })
    }

    /** What a KM warmup loads, asked for the way a turn asks; throws a cancellation on decline. */
    async function ensureKmWarmupModels(): Promise<void> {
      const downloads = [
        ...(await getDownloadParamsForCurrentModelIfRequired('llm')),
        ...(await getDownloadParamsForCurrentModelIfRequired('embedding')),
      ].filter((d, index, all) => index === all.findIndex((other) => other.repo_id === d.repo_id))
      if (downloads.length > 0) await requestDownload(downloads)
    }

    // Cloud Mode RAG: the chat LLM is remote and cannot embed, so bring up a
    // LOCAL embedding server (embeddingBackend) to embed documents + the query
    // before sending retrieved snippets to the remote model. No local LLM is
    // started. Missing/undownloaded models are handled by checkModelAvailability
    // (which prompts a download) ahead of this call; a truly absent local
    // embedding model surfaces a toast and RAG is skipped downstream.
    async function ensureCloudRagEmbeddingServer() {
      const embeddingModelName = activeEmbeddingModel.value
      if (!embeddingModelName) {
        toast.error(
          `RAG needs a local embedding model. Install one to use documents with ${HYBRID_CLOUD_NAME}.`,
        )
        return
      }
      const serviceName = backendToService[embeddingBackend.value]
      startBackendPreparation()
      try {
        await backendServices.ensureEmbeddingServerReady(serviceName, embeddingModelName)
        completeBackendPreparation()
      } catch (error) {
        completeBackendPreparation()
        toast.error(error instanceof Error ? error.message : String(error))
        throw error
      }
    }

    async function prepareBackendIfNeeded(options?: { remember?: boolean }) {
      console.log('in prepareBackendIfNeeded')

      // Cloud Mode: the chat LLM is remote — nothing to start, load, or
      // device-select for chat. But when RAG is active we still need a LOCAL
      // embedding server running to embed docs + query (see embeddingBackend).
      if (backend.value === 'cloud') {
        if (willUseRag.value) await ensureCloudRagEmbeddingServer()
        return
      }

      // Always show loading bar for llamaCPP/openVINO when ensuring backend readiness
      // This ensures consistent UX even when switching back to a previously-used backend
      if (backend.value === 'llamaCPP' || backend.value === 'openVINO') {
        startBackendPreparation()
        try {
          await ensureBackendReadiness(options)
          completeBackendPreparation()
        } catch (error) {
          completeBackendPreparation() // Reset state on error
          throw error
        }
      }

      // cloud returned early above, so this only runs for local backends.
      const inferenceBackendService = backendToService[backend.value]
      if (inferenceBackendService) {
        await backendServices.resetLastUsedInferenceBackend(inferenceBackendService)
        backendServices.updateLastUsedBackend(inferenceBackendService)
      }
    }

    async function ensureReadyForInference(options?: { remember?: boolean }) {
      await checkModelAvailability()
      await prepareBackendIfNeeded(options)
    }

    // ========================================================================
    // Chat Preset Management
    // ========================================================================

    // Get setting key for current preset (includes variant if present)
    function getSettingsKey(): string {
      if (!activePreset.value?.name) return ''
      const variantName = presetsStore.activeVariantName[activePreset.value.name]
      return variantName ? `${activePreset.value.name}:${variantName}` : activePreset.value.name
    }

    /**
     * Follow a renamed preset's settings to its current name, so a rename does not
     * silently reset the model, context size and thinking state the user chose for
     * it (the settings key is the preset's name, plus its variant).
     */
    function migrateRenamedPresetSettings(): void {
      settingsPerPreset.value = renamePresetSettings(settingsPerPreset.value)
    }

    const isSystemPromptVisible = computed(() => activePreset.value?.advancedMode === true)
    // Currently unused inside the store; kept (with the convention `_` prefix) as a
    // ready-to-expose computed for UI components that want to mirror the preset's
    // tools-toggle visibility without re-deriving the rule.
    const _isToolsToggleVisible = computed(
      () => activePreset.value?.showTools === true && modelSupportsToolCalling.value,
    )

    function getDefaultToolsEnabled(preset: ChatPreset): boolean {
      if (toolsOffByDefault.value || !modelSupportsToolCalling.value) return false
      return preset.toolsEnabledByDefault ?? preset.requiresToolCalling === true
    }

    /** Local services the active chat preset can run on — the seed's targets. */
    function presetDeviceServices(): BackendServiceName[] {
      const preset = activePreset.value
      if (!preset?.backends) return []
      return [...new Set(preset.backends.flatMap((b) => backendToService[b] ?? []))]
    }

    function serviceDevices(serviceName: string): readonly InferenceDevice[] {
      return backendServices.info.find((s) => s.serviceName === serviceName)?.devices ?? []
    }

    // A first-use bag may seed before a service's device list arrives. Detection is
    // fired and the missing picks land when the lists do — same settings still
    // active, still unpinned, and only where no pick was made since.
    let pendingDeviceSeed: { settingsKey: string; services: BackendServiceName[] } | null = null

    function armPendingDeviceSeed(
      services: readonly BackendServiceName[],
      pref: PreferredDevice | null,
      settingsKey: string,
    ): void {
      pendingDeviceSeed = null
      if (!pref) return
      const missing = services.filter((s) => serviceDevices(s).length === 0)
      if (missing.length === 0) return
      pendingDeviceSeed = { settingsKey, services: missing }
      for (const serviceName of missing) {
        void backendServices.detectDevices(serviceName).then(settlePendingDeviceSeed, () => {})
      }
    }

    function settlePendingDeviceSeed(): void {
      const pending = pendingDeviceSeed
      if (!pending) return
      pendingDeviceSeed = null
      if (getSettingsKey() !== pending.settingsKey) return
      const binding = activeSettingsBinding()
      if (!binding || binding.pinned()) return
      const picks = seededDevicePicks(pending.services, getStoredPreferredDevice(), serviceDevices)
      for (const serviceName of Object.keys(picks)) {
        if (sessionDevices.value[serviceName] === undefined) continue
        delete picks[serviceName]
      }
      if (Object.keys(picks).length === 0) return
      console.log('Seeding late device picks', pending.settingsKey, picks)
      sessionDevices.value = { ...sessionDevices.value, ...picks }
    }

    // Load saved settings for the active preset
    function loadSettingsForActivePreset() {
      console.log('Loading settings for active preset', activePreset.value)
      if (!activePreset.value) return

      const settingsKey = getSettingsKey()
      if (!settingsKey) return

      // Set flag to prevent watcher from interfering
      isLoadingSettings = true

      const defaultSettings = settingsPerPreset.value[settingsKey] || {}
      const binding = activeSettingsBinding()
      const sessionSettings = binding?.load(defaultSettings, embeddingBackend.value) ?? null
      const savedSettings = sessionSettings ?? defaultSettings

      // The device is a Session Setting: restore the Session's own picks, or
      // fall back to the machine selection (an empty map, including when no
      // Session holds this preset's settings). Any service the Session never
      // chose — a bag this load creates, or a stored one whose `devices` map
      // lacks the entry (main mints new records with `settings: {}`, and a "+"
      // copy carries the source's) — starts on the stored default GPU where it
      // differs from the machine selection. A sent Session never re-seeds: it
      // keeps whatever it ran on.
      const pinned = binding !== null && sessionSettings !== null && binding.pinned()
      let restoredDevices = coerceDeviceMap(savedSettings.devices)
      // Kokoro picks were stored under the OpenVINO service key before it had its own list.
      const legacyKokoro = restoredDevices['openvino-backend']
      if (activePreset.value.ttsPreset && legacyKokoro && !restoredDevices[OVMS_TTS_DEVICE_KEY]) {
        restoredDevices = { ...restoredDevices, [OVMS_TTS_DEVICE_KEY]: legacyKokoro }
      }
      let seededIntoBag = false
      if (!pinned) {
        const missing = presetDeviceServices().filter((s) => restoredDevices[s] === undefined)
        const pref = getStoredPreferredDevice()
        const picks = seededDevicePicks(missing, pref, serviceDevices)
        if (Object.keys(picks).length > 0) {
          console.log(
            'Seeding device picks for new session',
            settingsKey,
            sessionSettings === null ? '(first use)' : '(bag had no device entry)',
            'preferred:',
            pref ? preferredDeviceKey(pref) : null,
            'picks:',
            picks,
          )
          restoredDevices = { ...restoredDevices, ...picks }
          seededIntoBag = true
        }
        armPendingDeviceSeed(missing, pref, settingsKey)
      }
      sessionDevices.value = restoredDevices
      // A sent session's stored backend is applied as-is; an unusable one blocks Send instead.
      const pinnedBackend = pinned ? (savedSettings.backend as LlmBackend | undefined) : undefined
      console.log('Loading settings for preset', settingsKey, savedSettings)
      const preset = activePreset.value

      // Backend and preferred model go through the shared silent repair: an unavailable
      // choice is replaced rather than restored. A preset with no saved backend never
      // inherits the previously active preset's backend. The device is a Session
      // Setting, restored above from the same bag.
      const repaired = repairChatSettings(
        { backend: savedSettings.backend as LlmBackend | undefined },
        {
          presetBackends: pinnedBackend ? [pinnedBackend] : (preset.backends ?? []),
          presetPreferredModels: preset.preferredModels,
          cloudEnabled: pinned || cloudMode.isFeatureEnabled,
          runningBackends: llmBackendTypes.filter((b) => {
            const info = backendServices.info.find((s) => s.serviceName === backendToService[b])
            return info?.status === 'running'
          }),
          models: llmModels.value,
          onNpu: isNpuDevice(selectedDeviceFor('openVINO')?.id),
        },
      )
      if (repaired.backend) backend.value = repaired.backend

      // Load selected models (per backend)
      if (savedSettings.selectedModels !== undefined) {
        selectedModels.value = {
          ...selectedModels.value,
          ...(savedSettings.selectedModels as LlmBackendKV),
        }
      } else if (repaired.model) {
        selectModel(backend.value, repaired.model)
      }

      // Load selected embedding models (per backend)
      if (savedSettings.selectedEmbeddingModels !== undefined) {
        const savedEmbeddingModels = savedSettings.selectedEmbeddingModels as LlmBackendKV
        // Update the embedding model for the current backend if it was saved
        if (savedEmbeddingModels[backend.value] !== undefined) {
          selectEmbeddingModel(backend.value, savedEmbeddingModels[backend.value]!)
        } else {
          // Merge all saved embedding models
          selectedEmbeddingModels.value = {
            ...selectedEmbeddingModels.value,
            ...savedEmbeddingModels,
          }
        }
      } else {
        const embeddingModelToUse = preset.embeddingModel || preset.rag?.embeddingModel
        if (embeddingModelToUse) {
          selectEmbeddingModel(backend.value, embeddingModelToUse)
        }
      }

      // Load max tokens
      if (savedSettings.maxTokens !== undefined) {
        maxTokens.value = savedSettings.maxTokens as number
      } else if (preset.maxNewTokens !== undefined) {
        maxTokens.value = preset.maxNewTokens
      }

      // Load context size. `requestedContextSize` is the one that survives a model
      // ceiling, so prefer it when restoring; settings saved before it existed only
      // carry the bounded `contextSize`, which is the best intent they can offer.
      if (savedSettings.requestedContextSize !== undefined) {
        requestedContextSize.value = savedSettings.requestedContextSize as number
        contextSize.value = (savedSettings.contextSize as number) ?? requestedContextSize.value
      } else if (savedSettings.contextSize !== undefined) {
        contextSize.value = savedSettings.contextSize as number
        requestedContextSize.value = contextSize.value
      } else if (preset.contextSize !== undefined) {
        contextSize.value = preset.contextSize
        requestedContextSize.value = preset.contextSize
      }

      // A saved size at or under the KM floor on the aiDAPTIV preset is the floor
      // the box was locked to (the preset used to ship 8192). Take the preset's
      // window unless the box has been committed since.
      contextSizeEdited.value = savedSettings.contextSizeEdited === true
      if (
        !contextSizeEdited.value &&
        preset.requiresPhison === true &&
        preset.contextSize !== undefined &&
        requestedContextSize.value <= PHISON_KM_CONTEXT_FLOOR &&
        preset.contextSize > requestedContextSize.value
      ) {
        requestedContextSize.value = preset.contextSize
        contextSize.value = preset.contextSize
      }

      // Load temperature, plus the model recommendation it came from (if any) so
      // applyModelInferenceDefaults can still tell an adopted value from a
      // deliberate one after a restart.
      if (savedSettings.temperature !== undefined) {
        temperature.value = savedSettings.temperature as number
      } else if (preset.temperature !== undefined) {
        temperature.value = preset.temperature
      }
      temperatureFromModel.value = savedSettings.temperatureFromModel as number | undefined

      // Load reasoning effort (only meaningful for models that recommend one).
      // A level we no longer offer is dropped rather than restored: a template
      // that does not know it aborts the whole turn, so a stale saved value
      // would otherwise poison the preset for good.
      reasoningEffort.value = knownReasoningEffort(savedSettings.reasoningEffort)
      reasoningEffortFromModel.value = knownReasoningEffort(savedSettings.reasoningEffortFromModel)

      // Load system prompt (only when user can modify it)
      if (isSystemPromptVisible.value && savedSettings.systemPrompt !== undefined) {
        console.log('Loading system prompt from saved settings', savedSettings.systemPrompt)
        systemPrompt.value = savedSettings.systemPrompt as string
      } else if (preset.systemPrompt) {
        console.log('Loading system prompt from preset', preset.systemPrompt)
        systemPrompt.value = preset.systemPrompt
      } else {
        console.log('Loading system prompt from default', defaultSystemPrompt)
        systemPrompt.value = defaultSystemPrompt
      }

      // Load metrics enabled
      if (savedSettings.metricsEnabled !== undefined) {
        metricsEnabled.value = savedSettings.metricsEnabled as boolean
      } else {
        // Set default value when no saved value exists
        metricsEnabled.value = false
      }

      // Load tools enabled — always honour savedSettings when present and fall
      // back to the preset default. The toggle's *visibility* is a UI concern
      // (preset opt-in + model capability) and must not clobber the persisted
      // value, particularly during the brief startup window where
      // `modelSupportsToolCalling` reports false until models hydrate.
      const defaultToolsEnabled = getDefaultToolsEnabled(preset)
      aipgToolsEnabled.value =
        (savedSettings.aipgToolsEnabled as boolean | undefined) ?? defaultToolsEnabled
      mcpToolsEnabled.value =
        (savedSettings.mcpToolsEnabled as boolean | undefined) ?? defaultToolsEnabled
      mcpServerIds.value = ((savedSettings.mcpServerIds as unknown[] | undefined) ?? []).filter(
        (id): id is string => typeof id === 'string',
      )
      toolDelegationEnabled.value =
        (savedSettings.toolDelegationEnabled as boolean | undefined) ?? true

      // Which built-in tools this preset may use (empty when unsaved, so
      // isBuiltinToolEnabled falls back to its per-tool defaults).
      builtinToolEnablement.value = toolEnablementForPreset(
        savedSettings.builtinToolEnablement,
        legacyToolEnablement.value,
        toolsOffByDefault.value ? allToolsOff() : {},
      )

      speakReplies.value = (savedSettings.speakReplies as boolean | undefined) ?? false

      // Per-workflow enablement for preset-backed tools (defaults to all-enabled
      // when unsaved, matching isWorkflowPresetEnabled's default).
      builtinToolPresetEnablement.value =
        (savedSettings.builtinToolPresetEnablement as Record<string, boolean> | undefined) ?? {}

      // Per-slot default preset choices (empty when unsaved; getDefaultWorkflow
      // then falls back to the first available preset for each slot).
      builtinToolDefaultPresets.value =
        (savedSettings.builtinToolDefaultPresets as Record<string, string> | undefined) ?? {}

      // Load thinking-enabled (defaults to true when unsaved; only takes effect for
      // models that support the toggle via modelSupportsThinkingToggle).
      thinkingEnabled.value = (savedSettings.thinkingEnabled as boolean | undefined) ?? true

      numAssistantTokens.value = normalizeNumAssistantTokens(savedSettings.numAssistantTokens)

      // Load retrieval mode. Persisted choice wins, else the preset's declared
      // default (aiDAPTIV™ ships `phisonKm`), else standard. Clamp to standard
      // when the preset doesn't advertise KM support — the toggle is what
      // changes the mode, including on the Phison preset.
      const savedRagMode = savedSettings.ragMode as 'standard' | 'phisonKm' | undefined
      const resolvedRagMode = savedRagMode ?? preset.defaultRagMode ?? 'standard'
      ragMode.value = preset.supportsPhisonKmRag === true ? resolvedRagMode : 'standard'
      console.log(
        `[textInference] loadSettingsForActivePreset: preset="${preset.name}" ` +
          `requiresPhison=${preset.requiresPhison} supportsPhisonKmRag=${preset.supportsPhisonKmRag} ` +
          `savedRagMode=${savedRagMode} resolvedRagMode=${resolvedRagMode} ` +
          `ragMode=${ragMode.value}`,
      )
      // Restore whatever stash was persisted for this preset (may be null — e.g. this
      // preset was never switched into KM mode, or was last saved in standard mode).
      stashedStandardContextSize.value =
        (savedSettings.stashedStandardContextSize as number | null | undefined) ?? null

      // Apply both contextSize bounds explicitly here, rather than relying on the clamp
      // watcher in phisonKmRag.ts: that watcher deliberately sits out preset loads
      // (it would otherwise evaluate the incoming value against the *outgoing* preset's
      // ragMode, since contextSize is written above but ragMode only just now), and it
      // only fires on a change anyway — so a persisted/preset value already outside the
      // bounds would survive the load untouched. By this point ragMode and the stash are
      // resolved, so enforceKmContextFloor reflects the INCOMING preset.
      const contextCeiling = maxContextSizeFromModel.value
      const contextFloor = enforceKmContextFloor.value ? PHISON_KM_CONTEXT_FLOOR : undefined

      if (contextFloor !== undefined && contextSize.value < contextFloor) {
        // Needs a fresh bump this load. Don't overwrite a stash we just restored from a
        // previous session (that one is the "true" pre-KM value) — only stash the
        // current value if there wasn't already one to preserve.
        if (stashedStandardContextSize.value === null) {
          stashedStandardContextSize.value = contextSize.value
        }
      } else if (contextFloor === undefined) {
        // The floor doesn't apply this load (standard mode, or KM unavailable for this
        // preset/model) — any restored stash has nothing to pair with, so drop it
        // rather than risk restoring a stale value on some future mode switch.
        stashedStandardContextSize.value = null
      }
      // Otherwise: the floor applies and contextSize already satisfies it (>= 16 384) —
      // keep the restored stash (or null) exactly as loaded; nothing to reconcile.

      // kmContextFloorReachable gates enforceKmContextFloor, so floor <= ceiling
      // whenever both bounds are present. Cloud Mode is exempt: contextSize is the
      // size we ask a local backend to allocate and is never sent to a provider.
      // From the requested size, not the bounded one already in `contextSize`: this
      // load may be arriving at a model with a *larger* ceiling than the one that last
      // bounded it, and re-clamping the previous result would never let it grow back.
      let boundedContextSize = requestedContextSize.value
      if (backend.value !== 'cloud') {
        if (contextCeiling !== undefined) {
          boundedContextSize = Math.min(boundedContextSize, contextCeiling)
        }
        if (contextFloor !== undefined) {
          boundedContextSize = Math.max(boundedContextSize, contextFloor)
        }
        if (boundedContextSize !== contextSize.value) {
          contextSizeAdjust(boundedContextSize)
        }
      }

      // The preset may have arrived without a temperature (or without one the
      // user chose), so fill in what the active model recommends. The model
      // itself did not change here, so the watcher would not fire.
      applyModelInferenceDefaults()

      // The cloud provider is global for every other preset, so only a session restores it.
      const sessionProvider = binding ? savedSettings.cloudProviderId : undefined
      if (
        typeof sessionProvider === 'string' &&
        cloudMode.providers.some((p) => p.id === sessionProvider)
      ) {
        cloudMode.selectProvider(sessionProvider)
      }

      // A session with no settings of its own (a Draft Session) takes the repaired
      // defaults, and a load that seeded device picks into an existing bag writes
      // them back so they survive without re-seeding on every load.
      const repairedFromDefaults = !pinned && binding === presetSessionBinding
      if (binding && (!sessionSettings || seededIntoBag || repairedFromDefaults)) {
        binding.save(sessionSettingsBag(), embeddingBackend.value, true)
      }
      if (pinned) binding.loaded(sessionSettingsBag(), embeddingBackend.value)

      // Defer clearing the flag so the persistence watcher (default flush:
      // 'pre') sees `isLoadingSettings === true` when it runs for the writes
      // above. Otherwise it would re-save the freshly-loaded values and
      // potentially clobber persisted state with bootstrapping defaults.
      nextTick(() => {
        isLoadingSettings = false
      })
    }

    // Reset settings for active preset to defaults
    function resetActivePresetSettings() {
      if (!activePreset.value) return

      const settingsKey = getSettingsKey()
      if (settingsKey) {
        settingsPerPreset.value[settingsKey] = {}
      }

      // Reload settings (which will use preset defaults)
      loadSettingsForActivePreset()
    }

    // ========================================================================
    // Per-thread preset stamping & reactivation
    // ========================================================================

    /**
     * Resolve the chat preset (+ variant) that should drive inference for a
     * given conversation: the live settings selection.
     */
    function resolvePresetForConversation(
      _conversationKey: string,
    ): { presetName: string; variant: string | null } | null {
      const presetName = presetsStore.activePresetName
      if (!presetName) return null
      return {
        presetName,
        variant: presetsStore.activeVariantName[presetName] ?? null,
      }
    }

    /**
     * Direct-apply preset reactivation: switch globals (active preset, variant,
     * settings) without going through `presetSwitching` so simple history
     * clicks don't trigger memory-alert dialogs.
     *
     * No-op when target already matches current globals.
     */
    function applyPresetToGlobals(presetName: string, variant: string | null): void {
      const target = presetsStore.presets.find((p) => p.name === presetName)
      if (!target) {
        console.warn(`applyPresetToGlobals: preset "${presetName}" not found, ignoring`)
        return
      }

      const currentName = presetsStore.activePresetName
      const currentVariant = currentName
        ? (presetsStore.activeVariantName[currentName] ?? null)
        : null

      const sameName = currentName === presetName
      const sameVariant = (currentVariant ?? null) === (variant ?? null)
      if (sameName && sameVariant) return

      presetsStore.activePresetName = presetName
      if (variant !== undefined) {
        presetsStore.setActiveVariant(presetName, variant)
      }
      loadSettingsForActivePreset()
    }

    /**
     * Stamp `conversationThreadMeta[conversationKey]` so the thread keeps a
     * record of which preset (+ variant) drove its most recent inference.
     * Called from generate/regenerate before running inference.
     */
    function stampMetaForConversation(conversationKey: string): void {
      const resolved = resolvePresetForConversation(conversationKey)
      if (!resolved) return
      conversations.setThreadMeta(conversationKey, {
        presetName: resolved.presetName,
        variant: resolved.variant,
      })
    }

    /**
     * Ensure the live `textInference` refs match the meta
     * of the target conversation, then return what was applied. Used by
     * `generate`/`regenerate` so the in-flight stream uses the thread's
     * preset, not whatever was last selected for an unrelated chat.
     */
    function ensureGlobalsMatchConversation(
      conversationKey: string,
    ): { presetName: string; variant: string | null } | null {
      const resolved = resolvePresetForConversation(conversationKey)
      if (!resolved) return null
      applyPresetToGlobals(resolved.presetName, resolved.variant)
      return resolved
    }

    // Track if we're currently loading settings to prevent watcher from saving during load
    let isLoadingSettings = false

    /** Ticks/unticks one MCP server for the active chat preset (Attributes tab). */
    function setMcpServerSelected(serverId: string, selected: boolean) {
      const current = mcpServerIds.value
      mcpServerIds.value = selected
        ? current.includes(serverId)
          ? current
          : [...current, serverId]
        : current.filter((id) => id !== serverId)
    }

    /** The live settings in the shape `settingsPerPreset` stores them. */
    function currentSettingsBag(): SettingsBag {
      return {
        backend: backend.value,
        selectedModels: { ...selectedModels.value },
        selectedEmbeddingModels: { ...selectedEmbeddingModels.value },
        maxTokens: maxTokens.value,
        contextSize: contextSize.value,
        requestedContextSize: requestedContextSize.value,
        contextSizeEdited: contextSizeEdited.value,
        temperature: temperature.value,
        temperatureFromModel: temperatureFromModel.value,
        reasoningEffort: reasoningEffort.value,
        reasoningEffortFromModel: reasoningEffortFromModel.value,
        systemPrompt: systemPrompt.value,
        metricsEnabled: metricsEnabled.value,
        aipgToolsEnabled: aipgToolsEnabled.value,
        mcpToolsEnabled: mcpToolsEnabled.value,
        mcpServerIds: [...mcpServerIds.value],
        toolDelegationEnabled: toolDelegationEnabled.value,
        builtinToolEnablement: { ...builtinToolEnablement.value },
        speakReplies: speakReplies.value,
        builtinToolPresetEnablement: { ...builtinToolPresetEnablement.value },
        builtinToolDefaultPresets: { ...builtinToolDefaultPresets.value },
        thinkingEnabled: thinkingEnabled.value,
        numAssistantTokens: numAssistantTokens.value,
        ragMode: ragMode.value,
        // Persisted so switching back to standard RAG still restores the pre-KM
        // value after an app restart (see stashedStandardContextSize declaration).
        stashedStandardContextSize: stashedStandardContextSize.value,
      }
    }

    /**
     * Where the Agent preset's live settings come from and go to: the active Agent Session
     * (registered by the agent store) instead of the preset's bag, which holds the defaults.
     */
    type SessionSettingsBinding = {
      /** The session's settings laid over the defaults, or null when it has none yet. */
      load: (
        defaults: SettingsBag,
        embeddingBackend: Exclude<LlmBackend, 'cloud'>,
      ) => SettingsBag | null
      /** `fromLoad` marks the repaired values a load hands back, as opposed to an edit. */
      save: (
        bag: SettingsBag,
        embeddingBackend: Exclude<LlmBackend, 'cloud'>,
        fromLoad?: boolean,
      ) => void
      /** Whether the active session was already sent, so its stored values must not be swapped. */
      pinned: () => boolean
      /** The live values right after a pinned session loaded. */
      loaded: (bag: SettingsBag, embeddingBackend: Exclude<LlmBackend, 'cloud'>) => void
    }
    let sessionSettingsBinding: SessionSettingsBinding | null = null

    function withoutToolChoices(bag: SettingsBag): SettingsBag {
      const {
        aipgToolsEnabled: _aipg,
        mcpToolsEnabled: _mcp,
        builtinToolEnablement: _builtin,
        ...rest
      } = bag
      return rest
    }

    /** The live bag plus the cloud provider, which only a session stores. */
    /** The live bag plus the session-owned values that never touch the preset defaults. */
    function sessionSettingsBag(): SettingsBag {
      return {
        ...currentSettingsBag(),
        cloudProviderId: cloudMode.selectedProviderId,
        devices: { ...sessionDevices.value },
      }
    }

    const sessionSettingsBindingRef = shallowRef<SessionSettingsBinding | null>(null)

    function bindSessionSettings(binding: SessionSettingsBinding | null): void {
      sessionSettingsBinding = binding
      sessionSettingsBindingRef.value = binding
    }

    /**
     * Every other chat preset's Session Settings (ADR-0004), bound by the Session Settings
     * store. `applies` says whether the open Session holds the given preset's settings.
     */
    type PresetSessionBinding = SessionSettingsBinding & {
      applies: (preset: ChatPreset) => boolean
    }
    let presetSessionBinding: PresetSessionBinding | null = null
    const presetSessionBindingRef = shallowRef<PresetSessionBinding | null>(null)

    function bindPresetSessionSettings(binding: PresetSessionBinding | null): void {
      presetSessionBinding = binding
      presetSessionBindingRef.value = binding
    }

    function activeSettingsBinding(): SessionSettingsBinding | null {
      const preset = activePreset.value
      if (!preset) return null
      if (usesSessionSettings(preset)) return sessionSettingsBinding
      return presetSessionBinding?.applies(preset) ? presetSessionBinding : null
    }

    /** True while the active preset shows settings the Session sent with: nothing may replace its stored model. */
    const sessionSettingsPinned = computed(() => {
      const preset = activePreset.value
      if (!preset) return false
      if (usesSessionSettings(preset)) return sessionSettingsBindingRef.value?.pinned() === true
      const binding = presetSessionBindingRef.value
      return binding?.applies(preset) === true && binding.pinned()
    })

    /** What can be served right now, for checking a sent session's stored settings. */
    const settingsAvailability = computed(() => ({
      models: llmModels.value.map((m) => ({ name: m.name, type: m.type })),
      embeddingModels: llmEmbeddingModels.value.map((m) => ({ name: m.name, type: m.type })),
      services: (['llamaCPP', 'openVINO'] as const).flatMap((b) => {
        const info = backendServices.info.find((s) => s.serviceName === backendToService[b])
        return info ? [{ backend: b, isSetUp: info.isSetUp, devices: info.devices }] : []
      }),
      cloudEnabled: cloudMode.isFeatureEnabled,
      cloudProviderIds: cloudMode.providers.map((p) => p.id),
      embeddingBackend: embeddingBackend.value,
    }))

    /**
     * What a turn on a preset with these Session Settings runs on, resolved against the
     * catalogs without touching the live controls (a session that is not the open one).
     */
    function inferenceForSettings(
      presetName: string,
      settings: AgentSessionSettings,
    ): StoredSessionInference {
      const preset = presetsStore.presets.find((entry) => entry.name === presetName)
      const chatPreset = preset?.type === 'chat' ? (preset as ChatPreset) : undefined
      const base = findSettingsForPreset(presetName) ?? {}
      const bag = sessionSettingsToBag(settings, base, embeddingBackend.value)
      return storedSessionInference(
        {
          ...bag,
          builtinToolEnablement: toolEnablementForPreset(
            bag.builtinToolEnablement,
            legacyToolEnablement.value,
          ),
        },
        {
          models: llmModels.value.filter((m) => m.type !== 'cloud'),
          embeddingModels: llmEmbeddingModels.value,
          services: (['llamaCPP', 'openVINO'] as const).flatMap((b) => {
            const info = backendServices.info.find((s) => s.serviceName === backendToService[b])
            return info ? [{ backend: b, ...info }] : []
          }),
          cloudProviders: cloudMode.providers.map((provider) => ({
            ...provider,
            models: provider.models.length ? provider.models : [CLOUD_DEFAULT_MODEL],
            capabilitiesFor: (name: string) => ({
              ...(provider.modelCapabilities?.[name] ?? { ...ASSUME_ALL_CAPABILITIES }),
              // The user's Edit-Capabilities word rides along so the strict
              // reasoning gate (storedSessionInference) sees the override too.
              overrideReasoning:
                modelPreferences.capabilityOverridesFor(CLOUD_MODEL_PATH_KEY, name)
                  ?.supportsReasoning === true,
              // Same resolution for the off-selection: a Channel turn run on
              // stored settings must switch thinking off the same way an
              // interactive one does (storedSessionInference). Each provider
              // contributes its own bundle — stored settings pin their
              // provider, which need not be the selected one.
              thinkingOff: resolveThinkingOffSelection(
                modelPreferences.capabilityOverridesFor(CLOUD_MODEL_PATH_KEY, name)
                  ?.thinkingOffParam,
                provider.thinkingOffToggles,
                {
                  model: name,
                  upstreamBaseUrl: provider.baseUrl,
                  modelToggles: modelPreferences.capabilityOverridesFor(CLOUD_MODEL_PATH_KEY, name)
                    ?.thinkingOffToggles,
                },
              ),
              // And the ask direction's learned state, for the same reason.
              thinkingAskRejected:
                modelPreferences.capabilityOverridesFor(CLOUD_MODEL_PATH_KEY, name)
                  ?.thinkingAskRejected === true,
            }),
          })),
          selectedCloudProviderId: cloudMode.selectedProviderId,
          cloudEmbeddingBackend: embeddingBackend.value,
          presetTemperature: chatPreset?.temperature,
          presetContextSize: chatPreset?.contextSize,
          presetMaxTokens: chatPreset?.maxNewTokens,
        },
      )
    }

    // Watch for setting changes and save them to settingsPerPreset
    // Note: Preset/variant changes are now handled by the orchestrator, not by watchers
    watch(
      [
        backend,
        selectedModels,
        selectedEmbeddingModels,
        maxTokens,
        contextSize,
        requestedContextSize,
        contextSizeEdited,
        temperature,
        reasoningEffort,
        systemPrompt,
        metricsEnabled,
        aipgToolsEnabled,
        mcpToolsEnabled,
        mcpServerIds,
        toolDelegationEnabled,
        builtinToolEnablement,
        speakReplies,
        builtinToolPresetEnablement,
        builtinToolDefaultPresets,
        thinkingEnabled,
        numAssistantTokens,
        ragMode,
        stashedStandardContextSize,
        sessionDevices,
        () => cloudMode.selectedProviderId,
      ],
      () => {
        // Don't save if we're loading settings (prevents overwriting during preset switch)
        if (isLoadingSettings) return

        const settingsKey = getSettingsKey()
        // Allow saving when settingsKey exists (preset name is available)
        if (!settingsKey) return

        const bag = currentSettingsBag()
        const binding = activeSettingsBinding()
        if (binding && binding === presetSessionBinding) {
          binding.save(sessionSettingsBag(), embeddingBackend.value)
          return
        }
        if (binding) {
          // The preset's bag holds the Default Settings; session-owned values go to the session.
          binding.save(sessionSettingsBag(), embeddingBackend.value)
          settingsPerPreset.value[settingsKey] = {
            ...settingsPerPreset.value[settingsKey],
            ...withoutSessionOwnedKeys(bag),
          }
          return
        }
        // Before a product mode is chosen the tool values are only a guess at its defaults.
        const saved = productMode.productMode === null ? withoutToolChoices(bag) : bag
        settingsPerPreset.value[settingsKey] = { ...settingsPerPreset.value[settingsKey], ...saved }
      },
      { deep: true },
    )

    // ========================================================================
    // Revisit-a-thread → reactivate that thread's last stamped preset
    // ========================================================================
    //
    // When the user opens an existing conversation in the desktop UI, restore
    // the preset (+ variant) it was last used with so editing/sending keeps
    // matching that thread's profile until the user changes the picker again.
    // Empty/unstamped threads do NOT clobber the picker.
    //
    // Direct-apply path — does not go through the memory-alert dialog logic in
    // `presetSwitching` because reading old chat history shouldn't produce
    // blocking modals.
    watch(
      () => conversations.activeKey,
      (newKey) => {
        // A Session's chat follows the live preset; opening a Session restores its preset itself.
        if (!newKey || sessionIdOfChatKey(newKey)) return
        const meta = conversations.getThreadMeta(newKey)
        if (!meta?.presetName) return
        const exists = presetsStore.presets.some((p) => p.name === meta.presetName)
        if (!exists) {
          // Preset removed since last use — leave the settings untouched and let
          // the next outbound generate stamp meta from current globals.
          return
        }
        applyPresetToGlobals(meta.presetName, meta.variant ?? null)
      },
      // `immediate: true` ensures the restored thread (set during conversations
      // store setup) gets its preset applied on startup — otherwise the very
      // first turn after launching the app uses whatever picker state was
      // persisted regardless of which thread the user resumes.
      { flush: 'post', immediate: true },
    )

    // Mirror the active conversation's RAG selection into the shared library's
    // live `isChecked` flags whenever the active conversation changes. A new /
    // empty conversation has no stored selection, so it starts with no enabled
    // RAG documents; switching back to a thread restores its selection. `immediate: true` restores
    // the resumed thread's selection on startup.
    watch(() => conversations.activeKey, syncRagSelectionForActiveKey, {
      flush: 'post',
      immediate: true,
    })

    // Initialize with first chat preset if available and no preset is selected
    // Note: We call loadSettingsForActivePreset() directly here instead of using
    // presetSwitching.switchPreset() because the watcher is synchronous.

    let initialSettingsLoaded = false

    // Initialize chat preset settings on startup.
    // `activePresetName` must resolve to a *chat-type* preset here — either a Chat
    // one or an Audio one (TTS / STT), whose mode `alignModeToActivePreset` then
    // follows. It may not:
    //   1. First launch: activePresetName is null.
    //   2. Subsequent launches: the persisted activePresetName can point at a
    //      non-chat preset (e.g. an image preset left active after the last
    //      image-gen session).
    // In both cases, reconcile it to the last-used chat preset (falling back to
    // the highest-priority one). Without this, Chat Settings' PresetSelector —
    // which filters to chat presets — can't find the active preset and renders
    // blank, even though the status bar shows the right preset via its own
    // last-used fallback. Keeping the two in sync is the whole point here.
    // Note: We set activePresetName / call loadSettingsForActivePreset() directly
    // instead of presetSwitching.switchPreset() because the watcher is synchronous.
    watch(
      () => presetsStore.selectableChatTypePresets,
      (chatTypePresets) => {
        if (chatTypePresets.length > 0 && !initialSettingsLoaded) {
          const activeIsChatTypePreset =
            presetsStore.activePresetName != null &&
            chatTypePresets.some((p) => p.name === presetsStore.activePresetName)

          if (!activeIsChatTypePreset) {
            // Only the Chat mode's own presets are candidates for the fallback: a
            // launch with nothing usable persisted belongs in Chat, not in Audio.
            const chatPresets = presetsStore.chatPresets
            const lastUsed = presetsStore.getLastUsedPreset(['chat'])
            const fallback =
              (lastUsed ? chatPresets.find((p) => p.name === lastUsed) : undefined) ??
              [...chatPresets].sort(
                (a, b) => (b.displayPriority || 0) - (a.displayPriority || 0),
              )[0]
            if (!fallback) return
            presetsStore.activePresetName = fallback.name
          }

          // Load settings for the (now guaranteed chat-type) active preset
          loadSettingsForActivePreset()
          initialSettingsLoaded = true
        }
      },
      { immediate: true },
    )

    // OVMS on an NPU runs only the models marked for it; another one crashes the server at launch.
    watch(
      [runningOnOpenvinoNpu, () => selectedModels.value.openVINO, llmModels],
      ([onNpu, selected]) => {
        if (!onNpu || !selected || sessionSettingsPinned.value) return
        const models = llmModels.value
        if (models.some((m) => m.name === selected && m.type === 'openVINO' && m.npuSupport)) {
          return
        }
        const replacement = npuModelFor(models, activePreset.value?.preferredModels?.openVINO)
        if (replacement && replacement !== selected) selectModel('openVINO', replacement)
      },
      { immediate: true },
    )

    return {
      bindSessionSettings,
      bindPresetSessionSettings,
      sessionSettingsPinned,
      settingsAvailability,
      inferenceForSettings,
      backend,
      activeModel,
      activeLlmModel,
      selectedModels,
      loadedInferenceProfile,
      applyInferenceProfile,
      llmModels,
      llmEmbeddingModels,
      embeddingBackend,
      activeEmbeddingModel,
      currentBackendUrl,
      localBackendUrl,
      metricsEnabled,
      aipgToolsEnabled,
      mcpToolsEnabled,
      mcpServerIds,
      setMcpServerSelected,
      toolDelegationEnabled,
      builtinToolEnablement,
      isBuiltinToolEnabled,
      setBuiltinToolEnabled,
      speakReplies,
      speakRepliesAllowed,
      builtinToolPresetEnablement,
      isWorkflowPresetEnabled,
      setWorkflowPresetEnabled,
      builtinToolDefaultPresets,
      getDefaultWorkflow,
      setDefaultWorkflow,
      screenshotWindow,
      maxTokens,
      contextSize,
      // Returned so the persist `pick` list can see it — Pinia only persists what setup() returns.
      requestedContextSize,
      markContextSizeEdited,
      maxContextSizeFromModel,
      effectiveContextWindow,
      effectiveMaxTokens,
      temperature,
      fontSizeClass,
      nameSizeClass,
      iconSizeClass,
      isMaxSize,
      isMinSize,
      ragList,
      ragMode,
      phisonSsdPresent,
      kmContextFloorReachable,
      phisonKmAvailable,
      isPhisonKmRag,
      kmWarmupStatus,
      kmWarmupBlocking,
      cancelKmWarmup,
      enforceKmContextFloor,
      contextSizeSettingSupported,
      contextSizeIsDynamic,
      systemPrompt,
      selectModel,
      selectEmbeddingModel,
      clearSelectionOfModel,
      getDownloadParamsForCurrentModelIfRequired,
      getMissingLlmModels,
      llmModelRefs,
      toggleMetrics,
      increaseFontSize,
      decreaseFontSize,
      addDocumentToRagList,
      embedInputUsingRag,
      updateFileCheckStatus,
      deleteFile,
      checkAllFiles,
      uncheckAllFiles,
      deleteAllFiles,
      formatRagSources,
      ensureBackendReadiness,
      checkModelAvailability,

      // NPU support
      runningOnOpenvinoNpu,

      // Preset management
      activePreset,
      resetActivePresetSettings,
      settingsPerPreset,
      loadSettingsForActivePreset,
      // Per-thread stamping & reactivation
      resolvePresetForConversation,
      stampMetaForConversation,
      ensureGlobalsMatchConversation,
      applyPresetToGlobals,
      pauseChatBackendSelectionMemory,

      // Tool calling support
      modelSupportsToolCalling,
      presetRequiresToolCalling,

      // Vision support
      modelSupportsVision,

      // Device the active backend is set to
      getCurrentDeviceId,
      getCurrentDeviceName,
      getDeviceNameForBackend,

      // Session-owned devices (per backend service)
      sessionDevices,
      setSessionDevice,
      sessionDeviceChoice,
      sessionDeviceDisplayId,
      sessionSttDeviceDisplayId,
      sessionTtsDeviceDisplayId,
      readinessDeviceChoice,

      // Thinking toggle support
      thinkingEnabled,
      modelSupportsThinkingToggle,

      // Cloud reasoning (strict capability gate + the thinking toggle)
      modelSupportsCloudReasoning,
      cloudReasoningActive,
      cloudThinkingOff,
      cloudThinkingAskRejected,

      // MTP draft length (OpenVINO speculative decoding)
      numAssistantTokens,
      modelSupportsMtp,

      // Per-model recommended inference settings (models.json inferenceDefaults)
      thinkingActive,
      recommendedSampling,
      samplingRequestBody,
      reasoningEffort,
      modelSupportsReasoningEffort,
      effectiveReasoningEffort,

      // Backend preparation state and methods
      isPreparingBackend: computed(() => backendReadinessState.isPreparingBackend),
      needsBackendPreparation,
      preparationReason,
      preparationMessage,
      startBackendPreparation,
      completeBackendPreparation,
      updateLastUsedConfig,
      prepareBackendIfNeeded,
      ensureReadyForInference,

      // RAG state
      willUseRag,

      // In-flight inference stream tracking (used by image tools to avoid
      // resetting an open chat-backend socket when freeing the GPU)
      migrateRenamedPresetSettings,
      migrateGlobalToolEnablement,
      init,
    }
  },
  {
    persist: {
      storage: demoAwareStorage,
      pick: [
        'backend',
        'selectedModels',
        'maxTokens',
        'contextSize',
        'requestedContextSize',
        'temperature',
        // `settingsPerPreset` and `ragList` are NOT persisted here anymore:
        // per-preset settings live in the kernel-owned preferences.json and
        // the RAG document list in rag/documents.json (step 8 §6.1), both
        // hydrated by init().
        'screenshotWindow',
      ],
    },
  },
)

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useTextInference, import.meta.hot))
}
