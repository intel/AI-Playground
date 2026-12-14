import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { demoAwareStorage } from '../demoAwareStorage'
import { makeFileBackedPreference } from '@/lib/fileBackedPreferences'
import { useComfyUiPresets } from './comfyUiPresets'
import { useDemoMode } from './demoMode'
import { useI18N } from './i18n'
import { useErrors } from './errors'
import { createAppError } from '../errors/appError'
import { useBackendServices } from './backendServices'
import { useSessions } from './sessions'
import { useGallery } from './gallery'
import { connectKernelEventStream } from '@/assets/js/projection/kernelProjection'
import type { ArtifactPhase, ArtifactRunOwner } from '@/types/kernelEvents'
import { usePresets, presetRequiresUserPrompt, type ComfyInput } from './presets'

// ComfyUI model-name/path helpers and the optional-model sentinel live in
// `@/lib/comfyWorkflow` (shared with the main-process artifact runner) and are
// re-exported here because this store has always been their import site.
import {
  normalizeComfyUIModelName,
  OPTIONAL_MODEL_NONE,
  requiredModelToComfyUIName,
} from '@/lib/comfyWorkflow'
export {
  modelNameForComfyApi,
  normalizeComfyUIModelName,
  OPTIONAL_MODEL_NONE,
  requiredModelToComfyUIName,
} from '@/lib/comfyWorkflow'
import type { PresetRequirementsData } from './dialogs'
import { getMissingComfyuiBackendModels } from './imageGenerationUtils'
import { imageUrlToDataUri, saveImageToMediaInput } from '@/lib/utils'
import { referenceSlotToFill } from '@/lib/referenceImageFit'
import { defaultReferenceSlots } from '@/lib/sessionDefaultInputs'
import { turnQueuedLabel } from '@/lib/queueActivityProjection'
import {
  runArtifact,
  type ArtifactKind,
  type ArtifactRequest,
  type ArtifactResult,
} from '../artifact/runArtifact'
import type { MediaRerun, TurnDeletion, TurnRemoval } from '@/lib/turnTypes'
import { SAFETY_NODE_TITLE } from '@/lib/sharedUsePolicy'
import type { Preset } from './presets'
import {
  coerceDeviceMap,
  displayDeviceId,
  resolveSessionDevice,
  type DeviceChoice,
} from '@/lib/deviceChoice'
import { getStoredPreferredDevice, seededDevicePicks } from '@/lib/preferredDevice'
import {
  getDemoModeInputImage,
  getDemoModeSketchInputImage,
  getDemoModeUpscaleInputImage,
} from './demoModeDefaults'

// MediaItem, the generation FSM state vocabulary and their predicates live in
// `@/types/mediaItem` (shared with the main-process artifact runner and the
// kernel event vocabulary) and are re-exported here as the historical import
// site.
import {
  isInFlight,
  mediaUrlOf,
  type GenerateState,
  type ImageMediaItem,
  type MediaItem,
} from '@/types/mediaItem'
export {
  hasDisplayableMedia,
  isInFlight,
  is3D,
  isImage,
  isVideo,
  PLACEHOLDER_IMAGE_URL,
} from '@/types/mediaItem'
export type {
  ComfyDynamicInputWithCurrent,
  GenerateState,
  GenerationSettings,
  ImageMediaItem,
  MediaItem,
  MediaItemState,
  Model3DMediaItem,
  VideoMediaItem,
} from '@/types/mediaItem'

const globalDefaultSettings = {
  seed: -1,
  width: 512,
  height: 512,
  inferenceSteps: 4,
  resolution: '512x512',
  batchSize: 1,
  negativePrompt: 'nsfw',
  safetyCheck: true,
}

const generalDefaultSettings = {
  prompt: '',
  seed: -1,
  safetyCheck: true,
  showPreview: true,
}

export const backendToService: Record<'comfyui', BackendServiceName> = {
  comfyui: 'comfyui-backend',
}

/**
 * Persistence key for a preset's saved settings and dynamic inputs: the preset
 * name, or `preset:variant` when one is applied. Shared by this store's
 * settings-per-preset map and the artifact runner, which resolves a workflow's
 * saved inputs without making it the active preset.
 */
export function presetSettingsKey(presetName: string, variant?: string | null): string {
  return variant ? `${presetName}:${variant}` : presetName
}

export { findBestResolution } from './imageGenerationUtils'

export const useImageGenerationPresets = defineStore('imageGenerationPresets', () => {
  const demoMode = useDemoMode()
  const presetsStore = usePresets()
  const comfyUi = useComfyUiPresets()
  const backendServices = useBackendServices()
  const errors = useErrors()
  const sessions = useSessions()
  const gallery = useGallery()
  const i18n = useI18N()
  const i18nState = i18n.state

  const activePreset = computed(() => {
    if (presetsStore.activePresetWithVariant?.type === 'comfy')
      return presetsStore.activePresetWithVariant
    return null
  })

  const processing = ref(false)
  const stopping = ref(false)
  /** "Queued (2nd), waiting for …" while the panel's run waits in the Turn Queue. */
  const queuedLabel = ref<string | null>(null)
  let panelAbort: AbortController | null = null

  const selectedGeneratedImageId = ref<string | null>(null)
  const selectedEditedImageId = ref<string | null>(null)
  const selectedVideoId = ref<string | null>(null)

  // general settings
  const prompt = ref<string>(generalDefaultSettings.prompt)
  const seed = ref<number>(generalDefaultSettings.seed)
  const safetyCheck = ref<boolean>(generalDefaultSettings.safetyCheck)
  const showPreview = ref<boolean>(generalDefaultSettings.showPreview)
  const batchSize = ref<number>(globalDefaultSettings.batchSize)

  const resetActivePresetSettings = () => {
    prompt.value = generalDefaultSettings.prompt
    seed.value = generalDefaultSettings.seed
    safetyCheck.value = generalDefaultSettings.safetyCheck
    showPreview.value = generalDefaultSettings.showPreview
    const settingsKey = getSettingsKey()
    if (settingsKey) {
      settingsPerPreset.value[settingsKey] = {}
      comfyInputsPerPreset.value[settingsKey] = undefined
    }
    loadSettingsForActivePreset()
  }

  // model specific settings
  const negativePrompt = ref<string>(globalDefaultSettings.negativePrompt)
  const width = ref<number>(globalDefaultSettings.width)
  const height = ref<number>(globalDefaultSettings.height)
  const inferenceSteps = ref<number>(globalDefaultSettings.inferenceSteps)
  const resolution = computed({
    get() {
      return `${width.value}x${height.value}`
    },
    set(newValue) {
      ;[width.value, height.value] = newValue.split('x').map(Number)
    },
  })

  // Get setting value from preset settings array
  const getSettingValue = (settingName: string): unknown => {
    if (!activePreset.value) return null
    const setting = activePreset.value.settings.find(
      (s) => 'settingName' in s && s.settingName === settingName,
    )
    return setting?.defaultValue ?? null
  }

  // Check if setting is displayed or modifiable
  const settingIsRelevant = (settingName: string): boolean => {
    if (!activePreset.value) return false
    const setting = activePreset.value.settings.find(
      (s) => 'settingName' in s && s.settingName === settingName,
    )
    return setting ? setting.displayed || setting.modifiable : false
  }

  const settings = {
    seed,
    inferenceSteps,
    width,
    height,
    resolution,
    batchSize,
    negativePrompt,
    safetyCheck,
    showPreview,
  }

  const backend = computed(() => {
    if (!activePreset.value) return 'comfyui' as const
    return activePreset.value.backend as 'comfyui'
  })

  const modelOptionsByType = ref<Record<string, string[]>>({})

  const comfyInputs = computed(() => {
    if (!activePreset.value || activePreset.value.backend !== 'comfyui') return []
    const inputRef = (input: ComfyInput): string => `${input.nodeTitle}.${input.nodeInput}`
    const savePerPreset = (input: ComfyInput, newValue: unknown) => {
      const settingsKey = getSettingsKey()
      if (!settingsKey) return
      patchSaved(settingsKey, 'inputs', { [inputRef(input)]: newValue })
    }
    const getSavedOrDefault = (input: ComfyInput) => {
      const settingsKey = getSettingsKey()
      // A Shared Use lock rewrites the default; a value saved before the lock must not show instead.
      if (input.nodeTitle === SAFETY_NODE_TITLE && input.modifiable === false) {
        return input.defaultValue
      }
      const raw = settingsKey
        ? (savedInputsFor(settingsKey)?.[inputRef(input)] ?? input.defaultValue)
        : input.defaultValue
      if (
        input.type === 'model' &&
        input.optional === true &&
        (raw === undefined || raw === '' || raw === OPTIONAL_MODEL_NONE)
      ) {
        return OPTIONAL_MODEL_NONE
      }
      return raw
    }

    const comfyInputs = activePreset.value.settings.filter(
      (s): s is ComfyInput => 'nodeTitle' in s && 'nodeInput' in s,
    )
    return comfyInputs.map((input) => {
      const _current = ref(getSavedOrDefault(input))

      const current = computed({
        get() {
          return _current.value
        },
        set(newValue) {
          _current.value = newValue
          savePerPreset(input, newValue)
        },
      })

      const base = { ...input, current }
      if (input.type === 'model' && input.modelType) {
        return { ...base, options: modelOptionsByType.value[input.modelType] ?? [] }
      }
      return base
    })
  })

  type PresetName = string
  type NodeInputReference = string
  const comfyInputsPerPreset = ref<
    Record<PresetName, Record<NodeInputReference, unknown> | undefined>
  >({})
  const settingsPerPreset = ref<Record<PresetName, Record<string, unknown>>>({})

  // Step 8 (§6.1): the per-preset settings are kernel-owned preferences
  // (preferences.json), hydrated before mount. Same legacy Pinia key as the
  // gallery records — hence legacySlim, so this half leaves the media half
  // for its own migrator (the two run sequentially inside init()).
  const settingsPrefs = makeFileBackedPreference({
    section: 'imageGenerationPresets',
    refs: { settingsPerPreset, comfyInputsPerPreset },
    legacyKey: 'imageGenerationPresets',
    legacySlim: true,
    toFile: (section) => {
      // `comfyUiPresets.queueBatch` snapshots each `comfyInputs[i].current.value`
      // into `MediaItem.dynamicSettings[].current`. Inpaint mask / outpaint
      // composite data URIs would inflate the persisted per-preset inputs —
      // keep them in memory but scrub the file copy (the old pinia
      // serializer's rule, moved here with the data).
      const isPersistableDataUri = (v: unknown): v is string =>
        typeof v === 'string' && (v.startsWith('data:image/') || v.startsWith('data:video/'))
      const inputs = section.comfyInputsPerPreset as Record<
        string,
        Record<string, unknown> | undefined
      >
      const filteredInputs: typeof inputs = {}
      for (const [presetName, presetInputs] of Object.entries(inputs)) {
        if (presetInputs === undefined) continue
        const filtered: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(presetInputs)) {
          if (!isPersistableDataUri(value)) filtered[key] = value
        }
        filteredInputs[presetName] = filtered
      }
      return { ...section, comfyInputsPerPreset: filteredInputs }
    },
  })

  /** A preset's saved settings and inputs in the shape both the defaults and a Session keep them. */
  type ComfySettingsValues = { settings: Record<string, unknown>; inputs: Record<string, unknown> }

  /** The open Session's Session Settings (ADR-0004); `use` returns null when no Session applies. */
  type ComfySessionBinding = {
    use: (settingsKey: string, defaults: ComfySettingsValues) => ComfySettingsValues | null
    peek: (settingsKey: string) => ComfySettingsValues | null
    write: (settingsKey: string, values: ComfySettingsValues) => void
    sent: (settingsKey: string) => boolean
  }
  const sessionBinding = shallowRef<ComfySessionBinding | null>(null)

  function bindSessionSettings(binding: ComfySessionBinding | null): void {
    sessionBinding.value = binding
  }

  function defaultsFor(settingsKey: string): ComfySettingsValues {
    return {
      settings: { ...settingsPerPreset.value[settingsKey] },
      inputs: { ...comfyInputsPerPreset.value[settingsKey] },
    }
  }

  /**
   * The defaults a first-use bag starts from, with the stored default GPU seeded into
   * `settings.devices` where it differs from the machine selection — the same rule a
   * chat bag's first use seeds under. Only a bag this call creates takes them (a
   * stored bag ignores the defaults), and the Default Settings never carry a pick.
   */
  function seededDefaultsFor(settingsKey: string): ComfySettingsValues {
    const defaults = defaultsFor(settingsKey)
    const picks = seededDevicePicks(
      ['comfyui-backend'],
      getStoredPreferredDevice(),
      (serviceName) =>
        backendServices.info.find((s) => s.serviceName === serviceName)?.devices ?? [],
    )
    if (Object.keys(picks).length === 0) return defaults
    return { ...defaults, settings: { ...defaults.settings, devices: picks } }
  }

  /**
   * A stored bag that never chose a device — a `settings: {}` record main mints,
   * a "+" copy — takes the default GPU under the same rule a first-use bag seeds.
   * A sent Session keeps whatever it ran on.
   */
  function seedStoredComfyDevicePick(settingsKey: string, effective: ComfySettingsValues): void {
    if (sessionBinding.value?.sent(settingsKey)) return
    const devices = coerceDeviceMap(effective.settings?.devices)
    if (devices['comfyui-backend'] !== undefined) return
    const picks = seededDevicePicks(
      ['comfyui-backend'],
      getStoredPreferredDevice(),
      (serviceName) =>
        backendServices.info.find((s) => s.serviceName === serviceName)?.devices ?? [],
    )
    const pick = picks['comfyui-backend']
    if (pick) {
      patchSaved(settingsKey, 'settings', { devices: { ...devices, 'comfyui-backend': pick } })
    }
  }

  function savedSettingsFor(settingsKey: string): Record<string, unknown> | undefined {
    return sessionBinding.value?.peek(settingsKey)?.settings ?? settingsPerPreset.value[settingsKey]
  }

  /** Saved inputs for a settings key: the open Session's when it has used the preset. */
  function savedInputsFor(settingsKey: string): Record<string, unknown> | undefined {
    return (
      sessionBinding.value?.peek(settingsKey)?.inputs ?? comfyInputsPerPreset.value[settingsKey]
    )
  }

  function patchSaved(
    settingsKey: string,
    part: keyof ComfySettingsValues,
    patch: Record<string, unknown>,
  ): void {
    const inSession = sessionBinding.value?.peek(settingsKey)
    if (inSession) {
      sessionBinding.value!.write(settingsKey, {
        ...inSession,
        [part]: { ...inSession[part], ...patch },
      })
      return
    }
    const map = part === 'settings' ? settingsPerPreset : comfyInputsPerPreset
    map.value[settingsKey] = { ...map.value[settingsKey], ...patch }
  }

  let loadingSettings = false

  let modelOptionsLoadToken = 0

  async function loadModelOptionsForActivePreset() {
    const loadToken = ++modelOptionsLoadToken
    const preset = activePreset.value
    if (!preset || preset.backend !== 'comfyui') {
      modelOptionsByType.value = {}
      return
    }
    const modelInputs = preset.settings.filter(
      (s): s is ComfyInput & { modelType: string } =>
        'nodeTitle' in s && 'nodeInput' in s && s.type === 'model' && !!s.modelType,
    )
    const modelTypes = [...new Set(modelInputs.map((s) => s.modelType))]
    const required = preset.requiredModels ?? []
    const optionalModelTypes = new Set(
      modelInputs.filter((s) => s.optional === true).map((s) => s.modelType),
    )
    const nextOptions: Record<string, string[]> = {}
    for (const modelType of modelTypes) {
      let fromDisk: string[] = []
      try {
        fromDisk = await window.electronAPI.getComfyUIModels(modelType)
      } catch (e) {
        console.error('Failed to load ComfyUI models', { modelType, error: e })
        // ComfyUI path may be missing or backend not running; still show required models
      }
      const fromRequired = required
        .filter((r) => r.type === modelType)
        .map((r) => requiredModelToComfyUIName(r.model))
      const normalizedRequired = fromRequired.map(normalizeComfyUIModelName)
      const normalizedDisk = fromDisk.map(normalizeComfyUIModelName)
      let merged = [...new Set([...normalizedRequired, ...normalizedDisk])]
      if (optionalModelTypes.has(modelType)) {
        merged = [OPTIONAL_MODEL_NONE, ...merged]
      }
      nextOptions[modelType] = merged
    }
    if (loadToken === modelOptionsLoadToken) {
      modelOptionsByType.value = nextOptions
    }
  }

  // Watch preset object so we re-run after preset reload (same name, new definition) and on preset switch
  watch(
    () => activePreset.value,
    () => {
      loadModelOptionsForActivePreset()
    },
    { immediate: true },
  )

  // Watch resolution changes and sync to target width/height ComfyInputs (for inpainting with target resolution)
  watch(resolution, (newResolution) => {
    const [newWidth, newHeight] = newResolution.split('x').map(Number)

    // Find target width and height ComfyInputs
    const targetWidthInput = comfyInputs.value.find(
      (input) => input.nodeTitle === 'width' && input.nodeInput === 'value',
    )
    const targetHeightInput = comfyInputs.value.find(
      (input) => input.nodeTitle === 'height' && input.nodeInput === 'value',
    )

    // Update them if they exist
    if (targetWidthInput && targetWidthInput.current) {
      targetWidthInput.current.value = newWidth
    }
    if (targetHeightInput && targetHeightInput.current) {
      targetHeightInput.current.value = newHeight
    }
  })

  const isLocked = (settingName: string): boolean =>
    activePreset.value?.settings.some(
      (s) => 'settingName' in s && s.settingName === settingName && s.modifiable === false,
    ) ?? false

  const isModifiable = (settingName: string): boolean => {
    if (!activePreset.value) return false
    const setting = activePreset.value.settings.find(
      (s) => 'settingName' in s && s.settingName === settingName,
    )
    return setting?.modifiable ?? false
  }

  /**
   * Whether the currently active ComfyUI preset requires a user-entered
   * prompt. Defaults to `true` when no preset is active so that bare-bones
   * UI states still treat the prompt as required.
   *
   * The source of truth is the structured prompt setting (see
   * `presetRequiresUserPrompt`). Submission/validation code (e.g.
   * `PromptArea.vue`) MUST consult this flag rather than re-deriving the
   * contract locally.
   */
  const requiresUserPrompt = computed(() =>
    activePreset.value ? presetRequiresUserPrompt(activePreset.value) : true,
  )

  // Change the settings key to include variant
  function getSettingsKey(): string {
    if (!activePreset.value?.name) return ''
    let variantName: string | undefined = presetsStore.activeVariantName[activePreset.value.name]

    // If preset has variants but no variant is selected, use first variant
    if (!variantName && activePreset.value.variants && activePreset.value.variants.length > 0) {
      const firstVariant = presetsStore.getFirstVariantName(activePreset.value)
      if (firstVariant) {
        variantName = firstVariant
      }
    }

    return presetSettingsKey(activePreset.value.name, variantName)
  }

  // Note: Preset/variant changes are now handled by the orchestrator (usePresetSwitching),
  // which calls loadSettingsForActivePreset() explicitly. No watcher needed.

  /** The Session's device pick for a service, when the open Session holds this preset's settings. */
  function sessionDeviceChoice(serviceName: string): DeviceChoice | undefined {
    const settingsKey = getSettingsKey()
    if (!settingsKey) return undefined
    return coerceDeviceMap(savedSettingsFor(settingsKey)?.devices)[serviceName]
  }

  /** What a bound dropdown shows: the Session's pick, else the machine selection. */
  function sessionDeviceDisplayId(serviceName: string): string | undefined {
    const info = backendServices.info.find((s) => s.serviceName === serviceName)
    return displayDeviceId(info?.devices ?? [], sessionDeviceChoice(serviceName))
  }

  /**
   * A Session-owned device pick. Only written while the open Session holds this
   * preset's settings — never into the Default Settings.
   */
  function setSessionDevice(serviceName: string, choice: DeviceChoice): void {
    const settingsKey = getSettingsKey()
    if (!settingsKey || !sessionBinding.value?.peek(settingsKey)) return
    const devices = coerceDeviceMap(savedSettingsFor(settingsKey)?.devices)
    patchSaved(settingsKey, 'settings', { devices: { ...devices, [serviceName]: choice } })
  }

  /**
   * The verified device picks a run ships: entries whose stored choice still
   * resolves to a live device. Absent when the Session never picked one.
   */
  function runDeviceChoicesFor(settingsKey?: string): Record<string, DeviceChoice> | undefined {
    const key = settingsKey ?? getSettingsKey()
    if (!key) return undefined
    const stored = coerceDeviceMap(savedSettingsFor(key)?.devices)
    const verified: Record<string, DeviceChoice> = {}
    for (const [serviceName, choice] of Object.entries(stored)) {
      const info = backendServices.info.find((s) => s.serviceName === serviceName)
      const device = info ? resolveSessionDevice(info.devices, choice) : undefined
      if (device && (device.id === choice.id || device.uuid === choice.uuid)) {
        verified[serviceName] = { id: device.id, uuid: device.uuid }
      }
    }
    return Object.keys(verified).length > 0 ? verified : undefined
  }

  function applyReferenceUrl(imageUrl: string) {
    const inputs = comfyInputs.value.filter((input) => input.type === 'image')
    const index = referenceSlotToFill(
      inputs.map((input) => ({ optional: input.optional, value: input.current.value })),
      imageUrl,
    )
    if (index === null) return
    inputs[index].current.value = imageUrl
  }

  function inputImageUrl(): string | undefined {
    const input = comfyInputs.value.find(
      (candidate) => candidate.type === 'image' && candidate.current.value,
    )
    return input ? String(input.current.value) : undefined
  }

  /** The mode whose default image input the active preset takes; image generation takes none. */
  const defaultImageInputMode = computed<'imageEdit' | 'video' | null>(() => {
    const category = activePreset.value?.category
    const mode =
      category === 'edit-images' ? 'imageEdit' : category === 'create-videos' ? 'video' : null
    return mode && comfyInputs.value.some((input) => input.type === 'image') ? mode : null
  })

  /** The last input the user chose by hand (load, drop, Edit / Make-video), for the default to yield to. */
  const inputPick = ref<{ mode: WorkflowModeType; at: number } | null>(null)

  function noteInputPicked(mode: WorkflowModeType): void {
    inputPick.value = { mode, at: Date.now() }
  }

  /**
   * Fills the active preset's image inputs with a Session artifact. Only inside the open
   * Session's settings, so the default never lands in the Default Settings.
   */
  function fillDefaultReference(imageUrl: string): boolean {
    const settingsKey = getSettingsKey()
    if (!defaultImageInputMode.value || !settingsKey || !sessionBinding.value?.peek(settingsKey)) {
      return false
    }
    const inputs = comfyInputs.value.filter((input) => input.type === 'image')
    const slots = inputs.map((input) => ({ optional: input.optional, value: input.current.value }))
    for (const index of defaultReferenceSlots(slots)) {
      if (inputs[index].current.value !== imageUrl) inputs[index].current.value = imageUrl
    }
    return true
  }

  // History selection (and a repeat click on the already-selected row) fills the
  // primary reference slot. An image that is already in a slot was just loaded
  // there, so it must not be copied onto slot 1.
  function syncSelectedReferenceImage() {
    const category = activePreset.value?.category
    const id =
      category === 'edit-images'
        ? selectedEditedImageId.value
        : category === 'create-videos'
          ? selectedVideoId.value
          : null
    if (!id) return
    const image = generatedImages.value.find((img) => img.id === id)
    if (!image || image.type !== 'image' || !image.fromImageGen) return
    applyReferenceUrl(image.imageUrl)
  }

  watch(
    () => [selectedEditedImageId.value, selectedVideoId.value, activePreset.value?.name] as const,
    () => {
      syncSelectedReferenceImage()
    },
  )

  // Keep resolution in sync with width/height
  watch(resolution, () => {
    const [w, h] = resolution.value.split('x').map(Number)
    settings.width.value = w
    settings.height.value = h
  })

  watch(
    [inferenceSteps, width, height, batchSize, seed, negativePrompt, safetyCheck, showPreview],
    () => {
      if (loadingSettings) return
      console.log('### watch inferenceSteps, width, height, batchSize', {
        inferenceSteps: inferenceSteps.value,
        width: width.value,
        height: height.value,
        batchSize: batchSize.value,
      })
      const saveToSettingsPerPreset = (settingName: keyof typeof settings) => {
        const settingsKey = getSettingsKey()
        if (!settingsKey) return
        if (isModifiable(settingName)) {
          patchSaved(settingsKey, 'settings', { [settingName]: settings[settingName]?.value })
        }
      }
      saveToSettingsPerPreset('seed')
      saveToSettingsPerPreset('inferenceSteps')
      saveToSettingsPerPreset('width')
      saveToSettingsPerPreset('height')
      saveToSettingsPerPreset('resolution')
      saveToSettingsPerPreset('batchSize')
      saveToSettingsPerPreset('negativePrompt')
      saveToSettingsPerPreset('safetyCheck')
      saveToSettingsPerPreset('showPreview')
    },
  )

  const generatedImages = ref<MediaItem[]>([])
  const currentState = ref<GenerateState>('no_start')
  const stepText = ref('')
  // Human-readable message for the most recent generation failure. Drives the
  // error panel in WorkflowResult.vue and the tool-call watchers; cleared at the
  // start of each generate().
  const lastError = ref<string | null>(null)

  // When a generation is started by a chat tool call, the tool sets this to its
  // activity id so the generation-phase activity (created in comfyUiPresets) nests
  // under the chat turn's activity. Null for the desktop image-gen path.
  const generationParentActivityId = ref<string | null>(null)

  // Flip every not-yet-terminal media item to a terminal state. This is the
  // single place generation failures/cancellations land, so the UI and tool
  // watchers can no longer get stuck on an item that never leaves
  // 'queued'/'generating'.
  function settleInFlightItems(state: 'failed' | 'stopped') {
    generatedImages.value = generatedImages.value.map((item) =>
      isInFlight(item) ? { ...item, state } : item,
    )
  }

  // `generatedImages` is the live projection of in-flight runs plus the inputs
  // picked for Image Edit / Video. The gallery reads every Session's History
  // Entries instead, so nothing here writes `media/records/` any more; old
  // records still hydrate once so nothing a user picked before vanishes.
  const MEDIA_LEGACY_KEY = 'imageGenerationPresets'
  let mediaRecordsInitPromise: Promise<void> | null = null

  function addGalleryItem(item: MediaItem): void {
    generatedImages.value.push(item)
  }

  /** Read the pre-step-8 Pinia payload's gallery, if any, for the one-shot upload. */
  function readLegacyGeneratedImages(): unknown[] | null {
    const raw = demoAwareStorage.getItem(MEDIA_LEGACY_KEY)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as { generatedImages?: unknown }
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.generatedImages)) {
        return null
      }
      return parsed.generatedImages.length > 0 ? parsed.generatedImages : null
    } catch {
      return null
    }
  }

  // Slim only the gallery half; the settings half of this key is uploaded
  // next. A failed upload leaves `generatedImages` in place to retry next boot.
  function slimLegacyKey(): void {
    const raw = demoAwareStorage.getItem(MEDIA_LEGACY_KEY)
    if (!raw) return
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || !('generatedImages' in parsed)) return
      delete parsed.generatedImages
      if (Object.keys(parsed).length === 0) {
        demoAwareStorage.removeItem(MEDIA_LEGACY_KEY)
      } else {
        demoAwareStorage.setItem(MEDIA_LEGACY_KEY, JSON.stringify(parsed))
      }
    } catch {
      // An unparsable payload is best left alone; the next boot retries it.
    }
  }

  async function init(): Promise<void> {
    if (mediaRecordsInitPromise) return mediaRecordsInitPromise
    mediaRecordsInitPromise = (async () => {
      const errorsStore = useErrors()
      let bootstrap: Awaited<ReturnType<typeof window.electronAPI.mediaItems.bootstrap>> | null =
        null
      let bootstrapError: unknown = null
      try {
        bootstrap = await window.electronAPI.mediaItems.bootstrap()
        const legacy = readLegacyGeneratedImages()
        if (legacy) {
          // Merge-migrate (idempotent): it also rescues the case where an
          // index exists but the legacy upload never ran — a boot whose
          // bootstrap failed wrote session items to files, which used to
          // strand the gallery copy in the key.
          const migrated = await window.electronAPI.mediaItems.migrate(legacy)
          if (migrated.status === 'ok') {
            bootstrap = migrated
            slimLegacyKey()
          } else if (migrated.status === 'error') {
            if (bootstrap.status === 'ok') {
              // The rescue failed; keep the file view, leave the key for the
              // next boot, but do not lose the failure silently.
              errorsStore.report(new Error(migrated.error), {
                category: 'backend',
                code: 'media-records/migrate-failed',
                severity: 'warning',
                surface: 'silent',
                technicalMessage: 'the legacy gallery upload failed; keeping the key to retry',
              })
            } else {
              // Nothing to fall back to — the generic error path reports it.
              bootstrap = { status: 'error', error: migrated.error }
            }
          }
        } else if (bootstrap.status !== 'error') {
          slimLegacyKey()
        }
      } catch (error) {
        bootstrap = null
        bootstrapError = error
      }
      if (!bootstrap) {
        errorsStore.report(bootstrapError ?? new Error('media records bootstrap IPC failed'), {
          category: 'backend',
          code: 'media-records/bootstrap-failed',
          severity: 'warning',
          surface: 'silent',
          technicalMessage: 'the record file store did not answer',
        })
      } else if (bootstrap.status === 'error') {
        errorsStore.report(new Error(bootstrap.error), {
          category: 'backend',
          code: 'media-records/bootstrap-failed',
          severity: 'warning',
          surface: 'silent',
          technicalMessage: 'the record file store rejected the boot hydration',
        })
        bootstrap = null
      }
      if (bootstrap && bootstrap.status === 'ok') {
        generatedImages.value = bootstrap.items
      }
      // The per-preset settings ride the same legacy Pinia key: run after
      // the media half so the two slims never interleave — each must see
      // the other's completed write, or a removed half comes back on the
      // next boot and the key never runs empty.
      await settingsPrefs.init()
    })()
    return mediaRecordsInitPromise
  }

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      settingsPrefs.dispose()
    })
  }

  function failGeneration(message: string) {
    lastError.value = message
    settleInFlightItems('failed')
    currentState.value = 'error'
    processing.value = false
    stopping.value = false
    queuedLabel.value = null
  }

  function cancelGeneration() {
    settleInFlightItems('stopped')
    currentState.value = 'no_start'
    processing.value = false
    stopping.value = false
    queuedLabel.value = null
  }

  function loadSettingsForActivePreset() {
    if (!activePreset.value) return

    const settingsKey = getSettingsKey()
    if (settingsKey) {
      const effective = sessionBinding.value?.use(settingsKey, seededDefaultsFor(settingsKey))
      if (effective) seedStoredComfyDevicePick(settingsKey, effective)
    }
    loadingSettings = true
    console.log(
      '### loadSettingsForActivePreset',
      settingsKey,
      JSON.stringify(savedSettingsFor(settingsKey), null, 2),
    )
    const getSavedOrDefault = (settingName: string) => {
      if (!settingsKey) return
      const saved = savedSettingsFor(settingsKey)?.[settingName]
      const presetValue = getSettingValue(settingName)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const globalDefaultValue: any =
        globalDefaultSettings[settingName as keyof typeof globalDefaultSettings]
      return saved ?? presetValue ?? globalDefaultValue
    }

    // Load standard settings from preset
    seed.value = getSavedOrDefault('seed') ?? generalDefaultSettings.seed
    inferenceSteps.value =
      getSavedOrDefault('inferenceSteps') ?? globalDefaultSettings.inferenceSteps
    width.value = getSavedOrDefault('width') ?? globalDefaultSettings.width
    height.value = getSavedOrDefault('height') ?? globalDefaultSettings.height
    resolution.value = getSavedOrDefault('resolution') ?? globalDefaultSettings.resolution
    batchSize.value = getSavedOrDefault('batchSize') ?? globalDefaultSettings.batchSize
    negativePrompt.value =
      getSavedOrDefault('negativePrompt') ?? globalDefaultSettings.negativePrompt
    const lockedOrSaved = (settingName: 'safetyCheck' | 'showPreview') =>
      isLocked(settingName) ? getSettingValue(settingName) : getSavedOrDefault(settingName)
    safetyCheck.value = lockedOrSaved('safetyCheck') ?? generalDefaultSettings.safetyCheck
    showPreview.value = lockedOrSaved('showPreview') ?? generalDefaultSettings.showPreview
    nextTick(() => {
      loadingSettings = false
    })

    syncSelectedReferenceImage()

    preloadImageDuringDemo()
  }

  async function preloadImageDuringDemo() {
    if (demoMode.guidance && activePreset.value?.category === 'edit-images') {
      const imageInput = comfyInputs.value.find((input) => input.type === 'image')
      let demoImage: string | null
      switch (activePreset.value?.name) {
        case 'Sketch to Photo':
          demoImage = getDemoModeSketchInputImage()
          break
        case 'Upscale':
          demoImage = getDemoModeUpscaleInputImage()
          break
        default:
          demoImage = getDemoModeInputImage()
      }
      if (imageInput && demoImage) {
        imageInput.current.value = await imageUrlToDataUri(demoImage)
      }

      // Also add the demo image to the history if not already present for this preset
      if (demoImage) {
        const alreadyInHistory = generatedImages.value.some(
          (img) =>
            img.mode === 'imageEdit' &&
            img.type === 'image' &&
            img.fromImageGen &&
            img.sourceImageUrl === demoImage,
        )
        if (!alreadyInHistory) {
          const sourceItem: ImageMediaItem = {
            id: 'demo-source',
            type: 'image',
            state: 'done',
            mode: 'imageEdit',
            imageUrl: demoImage,
            settings: {},
          }
          await copyImageAsInputForMode(sourceItem, 'imageEdit')
        }
      }
    }
  }

  async function copyImageAsInputForMode(image: MediaItem, mode: WorkflowModeType) {
    noteInputPicked(mode)
    const newImage: MediaItem = { ...image, id: crypto.randomUUID(), createdAt: Date.now() }
    newImage.mode = mode
    if (image.type === 'image' && newImage.type === 'image') {
      newImage.sourceImageUrl = image.imageUrl
      if (image.imageUrl.startsWith('aipg-media://')) {
        newImage.imageUrl = image.imageUrl
      } else {
        try {
          const dataUri = await imageUrlToDataUri(image.imageUrl)
          newImage.imageUrl = await saveImageToMediaInput(dataUri)
        } catch (error) {
          errors.report(error, {
            category: 'generation',
            code: 'generation/copy-input-failed',
            userMessage: 'Could not copy the image as a generation input.',
          })
        }
      }
      newImage.fromImageGen = true
    }

    addGalleryItem(newImage)
    if (mode === 'imageEdit') {
      selectedEditedImageId.value = newImage.id
    } else if (mode === 'video') {
      selectedVideoId.value = newImage.id
    }
  }

  function updateImage(newImage: MediaItem) {
    const existingImageIndex = generatedImages.value.findIndex((img) => img.id === newImage.id)
    if (existingImageIndex !== -1) {
      generatedImages.value.splice(existingImageIndex, 1, newImage)
    } else {
      generatedImages.value.push(newImage)
    }
  }

  // Only panel-owned runs drive the Image Gen overlay; tool-owned runs render
  // on their own tool card (artifactRuns store).
  const trackedArtifactRunIds = new Set<string>()
  function trackArtifactRun(runId: string): void {
    trackedArtifactRunIds.add(runId)
  }
  function untrackArtifactRun(runId: string): void {
    trackedArtifactRunIds.delete(runId)
  }

  function adoptArtifactRun(runId: string, owner?: ArtifactRunOwner): boolean {
    if (trackedArtifactRunIds.has(runId)) return true
    if (owner?.kind !== 'panel') return false
    trackArtifactRun(runId)
    return true
  }

  // ── Artifact run projection (architecture-target §4.1 step 5) ────────────
  // The main-process artifact runner is the engine; its kernel events drive
  // this store's legacy FSM vocabulary, so every downstream consumer (the
  // generation overlay, the FSM→activity bridge, the tool watchers) keeps
  // working unchanged. Phases map 1:1 onto the states the old engine set.
  function applyArtifactPhase(
    runId: string,
    phase: ArtifactPhase,
    progress?: { current: number; max: number },
    error?: string,
  ): void {
    if (phase !== 'queued') queuedLabel.value = null
    switch (phase) {
      case 'queued':
        processing.value = true
        break
      case 'preparing-backend':
        processing.value = true
        currentState.value = 'start_backend'
        stepText.value = ''
        break
      case 'installing-components':
        processing.value = true
        currentState.value = 'install_workflow_components'
        break
      case 'loading-components':
        processing.value = true
        currentState.value = 'load_workflow_components'
        break
      case 'loading-model':
        processing.value = true
        currentState.value = 'load_model'
        break
      case 'running':
        processing.value = true
        currentState.value = 'generating'
        if (progress) {
          stepText.value = `${i18nState.COM_GENERATING} ${progress.current}/${progress.max}`
        }
        break
      case 'completed':
        processing.value = false
        currentState.value = 'image_out'
        stepText.value = ''
        untrackArtifactRun(runId)
        break
      case 'failed':
        failGeneration(error ?? 'Generation failed')
        untrackArtifactRun(runId)
        break
      case 'cancelled':
        cancelGeneration()
        untrackArtifactRun(runId)
        break
    }
  }

  const artifactProjection = connectKernelEventStream(
    (event) => {
      if (event.type === 'artifact-phase') {
        if (!adoptArtifactRun(event.runId, event.owner)) return
        applyArtifactPhase(event.runId, event.phase, event.progress, event.error)
      } else if (event.type === 'queue-event') {
        if (event.kind !== 'artifact' || !trackedArtifactRunIds.has(event.runKey)) return
        queuedLabel.value =
          event.position === undefined
            ? null
            : turnQueuedLabel(i18nState, i18n.langName, event.position, event.holder)
      } else if (event.type === 'artifact-item') {
        if (adoptArtifactRun(event.runId, event.owner)) {
          updateImage(event.item)
        } else if (event.origin === 'renderer' && event.item.state === 'done') {
          // Chat tool output joins the gallery as main persists it, without the overlay.
          updateImage(event.item)
        }
      }
    },
    (snapshot) => {
      // A reconnected renderer resumes a panel run. Tool runs share this
      // snapshot slot but must not paint the panel.
      const run = snapshot.state.activeArtifactRun
      if (!run) return
      const known = new Set(generatedImages.value.map((item) => item.id))
      const hasTrackedItems = run.items.some((item) => known.has(item.id))
      if (!hasTrackedItems && run.owner?.kind !== 'panel') return
      trackArtifactRun(run.runId)
      applyArtifactPhase(run.runId, run.phase, run.progress, run.error ?? undefined)
      for (const item of run.items) {
        if (hasTrackedItems && !known.has(item.id)) continue
        updateImage(item)
      }
    },
  )
  artifactProjection.ready.catch((reason: unknown) => {
    console.warn('artifact run snapshot unavailable; waiting on stream events instead', reason)
  })
  if (import.meta.hot) {
    import.meta.hot.dispose(() => artifactProjection.dispose())
  }

  async function getMissingModelsFor(preset: Preset | null): Promise<DownloadModelParam[]> {
    if (!preset) return []
    return getMissingComfyuiBackendModels(preset.requiredModels ?? [])
  }

  async function getMissingModels(): Promise<DownloadModelParam[]> {
    return getMissingModelsFor(activePreset.value)
  }

  /**
   * Validates all requirements for a preset (backend, custom nodes, Python
   * packages, models) without making it the active preset.
   */
  async function validatePresetRequirementsFor(preset: Preset | null): Promise<{
    backendRunning: boolean
    missingCustomNodes: string[]
    missingPythonPackages: string[]
    missingModels: DownloadModelParam[]
    allRequirementsMet: boolean
  }> {
    if (!preset) {
      return {
        backendRunning: false,
        missingCustomNodes: [],
        missingPythonPackages: [],
        missingModels: [],
        allRequirementsMet: false,
      }
    }

    // Check backend status
    const backendServiceName =
      preset.type === 'comfy' ? backendToService[preset.backend as 'comfyui'] : 'comfyui-backend'
    const backendInfo = backendServices.info.find((s) => s.serviceName === backendServiceName)
    const backendRunning = backendInfo?.status === 'running'

    // Check custom nodes and Python packages (only for ComfyUI presets)
    let missingCustomNodes: string[] = []
    let missingPythonPackages: string[] = []
    if (preset.type === 'comfy') {
      const requirements = await comfyUi.checkPresetRequirements(preset)
      missingCustomNodes = requirements.missingCustomNodes
      missingPythonPackages = requirements.missingPythonPackages
    }

    // Check models
    const missingModels = await getMissingModelsFor(preset)

    const allRequirementsMet =
      backendRunning &&
      missingCustomNodes.length === 0 &&
      missingPythonPackages.length === 0 &&
      missingModels.length === 0

    return {
      backendRunning,
      missingCustomNodes,
      missingPythonPackages,
      missingModels,
      allRequirementsMet,
    }
  }

  /**
   * Validates all requirements for the active preset
   * @returns Object containing validation results for backend, custom nodes, Python packages, and models
   */
  async function validatePresetRequirements(): Promise<{
    backendRunning: boolean
    missingCustomNodes: string[]
    missingPythonPackages: string[]
    missingModels: DownloadModelParam[]
    allRequirementsMet: boolean
  }> {
    return validatePresetRequirementsFor(activePreset.value)
  }

  /**
   * Formats validation results into data structure for requirements dialog
   */
  function formatRequirementsForDialog(validation: {
    missingCustomNodes: string[]
    missingPythonPackages: string[]
    missingModels: DownloadModelParam[]
  }): PresetRequirementsData {
    return {
      missingModels: validation.missingModels.map((model) => ({
        name: model.repo_id,
        type: model.type,
      })),
      missingCustomNodes: validation.missingCustomNodes,
      missingPythonPackages: validation.missingPythonPackages,
    }
  }

  // kind is advisory until per-kind adapters exist (routing is by preset
  // mediaType), but it must still say what the panel actually asked for.
  const MODE_TO_ARTIFACT_KIND: Record<WorkflowModeType, ArtifactKind> = {
    imageGen: 'create-image',
    imageEdit: 'edit-image',
    video: 'create-video',
  }

  /**
   * UI submit path for the Image Gen / Edit / Video panels: build an
   * artifact request from the live form state and hand it to the shared
   * runner. Resolves when the run settles (not when it is queued) — the
   * prompt bar's busy state follows the FSM (`processing`) independently,
   * so callers must not read the promise as "render finished" either way.
   * The panel's source image rides the saved LoadImage inputs (the
   * selectedEditedImageId watch), not `request.source`: multi-slot edit
   * presets manage each slot through its own binding, and a generic
   * source injection would clobber slot 1.
   */
  async function generate(
    mode: WorkflowModeType = 'imageGen',
  ): Promise<ArtifactResult | undefined> {
    const preset = activePreset.value
    if (!preset || preset.type !== 'comfy') {
      errors.report(
        createAppError({
          category: 'validation',
          code: 'generation/no-preset',
          userMessage: 'No preset selected.',
          surface: 'toast',
        }),
      )
      return
    }

    return runPanelTurn(
      {
        kind: MODE_TO_ARTIFACT_KIND[mode],
        workflow: preset.name,
        variant: presetsStore.activeVariantName[preset.name] || undefined,
        mode,
        prompt: prompt.value,
        negativePrompt: negativePrompt.value,
        params: {
          seed: seed.value,
          width: width.value,
          height: height.value,
          inferenceSteps: inferenceSteps.value,
          batchSize: batchSize.value,
        },
      },
      mode === 'imageGen' ? undefined : inputImageUrl(),
    )
  }

  function regenerate(rerun: MediaRerun): Promise<ArtifactResult | undefined> {
    const { inputImageUrl: turnInputImageUrl, messageIds, fileUrls, ...request } = rerun
    return runPanelTurn(
      { kind: MODE_TO_ARTIFACT_KIND[rerun.mode], ...request },
      turnInputImageUrl,
      { messageIds, fileUrls },
    )
  }

  async function runPanelTurn(
    request: ArtifactRequest & { mode: WorkflowModeType },
    turnInputImageUrl: string | undefined,
    replaces?: TurnRemoval,
  ): Promise<ArtifactResult | undefined> {
    const mode = request.mode
    const asked = await sessions.ensureOpenSession()
    if (asked && !(await sessions.readyWorkspaceForTurn(asked))) return undefined
    lastError.value = null
    // Drop abandoned placeholders from a previous cancelled/failed run
    generatedImages.value = generatedImages.value.filter((item) => item.state === 'done')
    const inferenceBackendService = backendToService[backend.value]
    await backendServices.resetLastUsedInferenceBackend(inferenceBackendService)
    await backendServices.updateLastUsedBackend(inferenceBackendService)

    // Overlay and prompt-bar busy flag used to flip on the renderer websocket's
    // execution_start; the runner is in main now, so raise them here.
    processing.value = true
    currentState.value = 'start_backend'
    stepText.value = i18nState.COM_GENERATING

    const abort = new AbortController()
    panelAbort = abort
    const runId = crypto.randomUUID()
    let sessionId: string | null = null
    // UI runs are top-level: no parent activity (the runner resets the stale
    // tool-parented value the previous chat run may have left behind).
    try {
      sessionId = await sessions.ensureOpenSession()
      if (sessionId) {
        if (replaces) sessions.forgetTimelineMessages(sessionId, replaces.messageIds)
        sessions.beginMediaTurn(sessionId, {
          runId,
          mode,
          preset: request.workflow,
          prompt: request.prompt ?? '',
          inputImageUrl: turnInputImageUrl,
          createdAt: Date.now(),
          size:
            request.params?.width && request.params.height
              ? { width: request.params.width, height: request.params.height }
              : undefined,
          batchSize: request.params?.batchSize,
        })
      }
      const result = await runArtifact(request, {
        abortSignal: abort.signal,
        sessionId: sessionId ?? undefined,
        runId,
      })
      // A failed redo still replaces: its own failed turn stands in the old one's place.
      if (sessionId && replaces) await removeTurnFromSession(sessionId, replaces)
      return result
    } finally {
      if (sessionId) sessions.endMediaTurn(sessionId, runId)
      if (panelAbort === abort) panelAbort = null
      processing.value = false
      queuedLabel.value = null
    }
  }

  async function removeTurnFromSession(sessionId: string, removal: TurnRemoval): Promise<void> {
    await gallery.removeTurn(sessionId, removal)
    dropStripItems(new Set(removal.fileUrls))
  }

  function dropStripItems(urls: ReadonlySet<string>): void {
    const removedIds = new Set(
      generatedImages.value.filter((item) => urls.has(mediaUrlOf(item))).map((item) => item.id),
    )
    if (removedIds.size === 0) return
    generatedImages.value = generatedImages.value.filter((item) => !removedIds.has(item.id))
    if (selectedGeneratedImageId.value && removedIds.has(selectedGeneratedImageId.value))
      selectedGeneratedImageId.value = null
    if (selectedEditedImageId.value && removedIds.has(selectedEditedImageId.value))
      selectedEditedImageId.value = null
    if (selectedVideoId.value && removedIds.has(selectedVideoId.value)) selectedVideoId.value = null
  }

  async function deleteTurn(deletion: TurnDeletion): Promise<void> {
    const sessionId = sessions.openSessionId
    if (!sessionId) return
    await removeTurnFromSession(sessionId, deletion)
  }

  /** Stops the panel's own runs only — waiting or running, never another turn's media. */
  function stopGeneration() {
    if (stopping.value) return
    stopping.value = true
    panelAbort?.abort()
    const cancels = [...trackedArtifactRunIds].map((runId) =>
      window.electronAPI.artifact.cancel(runId),
    )
    void Promise.allSettled(cancels).finally(() => cancelGeneration())
  }

  function deleteImage(id: string) {
    generatedImages.value = generatedImages.value.filter((image) => image.id !== id)

    if (selectedGeneratedImageId.value === id) {
      selectedGeneratedImageId.value = null
    }
    if (selectedEditedImageId.value === id) {
      selectedEditedImageId.value = null
    }
    if (selectedVideoId.value === id) {
      selectedVideoId.value = null
    }
  }

  function deleteAllImages() {
    generatedImages.value.length = 0
  }

  function deleteAllImagesForMode(mode: WorkflowModeType) {
    generatedImages.value = generatedImages.value.filter((image) => image.mode !== mode)

    switch (mode) {
      case 'imageGen':
        selectedGeneratedImageId.value = null
        break
      case 'imageEdit':
        selectedEditedImageId.value = null
        break
      case 'video':
        selectedVideoId.value = null
        break
    }
  }

  // Initialize with first preset if available
  watch(
    () => presetsStore.presets,
    (presets) => {
      console.log('### watch presets', {
        presets: presetsStore.presets,
        activePreset: activePreset.value,
        activeVariantName: presetsStore.activeVariantName,
      })
      if (presets.length > 0 && !activePreset.value) {
        const firstComfyPreset = presets.find((p) => p.type === 'comfy')
        if (firstComfyPreset) {
          // If preset has variants, select first variant; otherwise pass null
          const firstVariantName =
            firstComfyPreset.variants && firstComfyPreset.variants.length > 0
              ? firstComfyPreset.variants[0].name
              : null
          presetsStore.setActiveVariant(firstComfyPreset.name, firstVariantName)
        }
      }
    },
    { immediate: true },
  )

  return {
    backend,
    activePreset,
    processing,
    queuedLabel,
    prompt,
    generatedImages,
    currentState,
    stepText,
    stopping,
    lastError,
    generationParentActivityId,
    failGeneration,
    cancelGeneration,
    safetyCheck,
    showPreview,
    inferenceSteps,
    seed,
    width,
    height,
    batchSize,
    negativePrompt,
    settingsPerPreset,
    comfyInputsPerPreset,
    comfyInputs,
    bindSessionSettings,
    defaultsFor,
    savedInputsFor,
    sessionDeviceChoice,
    sessionDeviceDisplayId,
    setSessionDevice,
    runDeviceChoicesFor,
    resetActivePresetSettings,
    getMissingModels,
    getMissingModelsFor,
    validatePresetRequirements,
    validatePresetRequirementsFor,
    formatRequirementsForDialog,
    updateImage,
    trackArtifactRun,
    untrackArtifactRun,
    generate,
    regenerate,
    deleteTurn,
    stopGeneration,
    deleteImage,
    deleteAllImages,
    deleteAllImagesForMode,
    selectedGeneratedImageId,
    selectedEditedImageId,
    selectedVideoId,
    settingIsRelevant,
    isModifiable,
    requiresUserPrompt,
    loadSettingsForActivePreset,
    syncSelectedReferenceImage,
    copyImageAsInputForMode,
    defaultImageInputMode,
    inputPick,
    noteInputPicked,
    fillDefaultReference,
    addGalleryItem,
    init,
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useImageGenerationPresets, import.meta.hot))
}
