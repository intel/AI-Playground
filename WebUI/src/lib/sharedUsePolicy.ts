import { z } from 'zod'

export const SHARED_USE_TEMPLATES = ['tradeShow', 'classroom', 'custom'] as const
export type SharedUseTemplate = (typeof SHARED_USE_TEMPLATES)[number]

export const DEFAULT_SAFETY_STRENGTH = 0.93

/** The ComfyUI node every preset must carry to run while the safety checker is locked. */
export const SAFETY_NODE_TITLE = 'SafetyCheckerStrength'

/** The presets the old curated demo folder shipped; a Trade-show setup without its own list shows these. */
export const TRADE_SHOW_PRESETS: readonly string[] = [
  'Assistant',
  'Draft Image',
  'HD Image',
  'Pro Image',
  'Pro 2 Image',
  'Edit by Prompt 2',
  'Sketch to Photo',
  'Inpaint',
  'Outpaint',
  'Upscale',
]

/**
 * Shared Use options beyond on/off, passcode and reset timeout. The keys are the
 * settings.json keys and the HKLM value names; every default is what Shared Use did
 * before these options existed, so an old settings file or policy keeps its behavior.
 */
export const SharedUseOptionsSchema = z.object({
  demoModeTemplate: z.enum(SHARED_USE_TEMPLATES).default('tradeShow'),
  demoModePromptDisabled: z.boolean().default(false),
  demoModeKiosk: z.boolean().default(true),
  demoModeLockSettings: z.boolean().default(true),
  demoModeAllowAttachments: z.boolean().default(false),
  demoModeSafetyLocked: z.boolean().default(true),
  demoModeSafetyStrength: z.number().min(0).max(1).default(DEFAULT_SAFETY_STRENGTH),
  demoModePreviewDisabled: z.boolean().default(true),
  demoModeToolCallingDisabled: z.boolean().default(true),
  /** null: the template's own default (the curated list for Trade-show, none otherwise). */
  demoModeDisabledPresets: z.array(z.string()).nullable().default(null),
  demoModeGuidance: z.boolean().default(true),
  demoModeSamplePrompts: z.boolean().default(true),
  demoModeEphemeral: z.boolean().default(true),
})
export type SharedUseOptions = z.infer<typeof SharedUseOptionsSchema>
export type SharedUseOptionKey = keyof SharedUseOptions

export const SHARED_USE_OPTION_KEYS = Object.keys(
  SharedUseOptionsSchema.shape,
) as SharedUseOptionKey[]

export function pickSharedUseOptions(source: SharedUseOptions): SharedUseOptions {
  return Object.fromEntries(
    SHARED_USE_OPTION_KEYS.map((key) => [key, source[key]]),
  ) as SharedUseOptions
}

export const TRADE_SHOW_OPTIONS: SharedUseOptions = SharedUseOptionsSchema.parse({})

export const CLASSROOM_OPTIONS: SharedUseOptions = {
  ...TRADE_SHOW_OPTIONS,
  demoModeTemplate: 'classroom',
  demoModeKiosk: false,
  demoModeAllowAttachments: true,
  demoModeDisabledPresets: [],
  demoModeGuidance: false,
  demoModeSamplePrompts: false,
}

/** The toggles a template fills in; Custom starts from whatever is set now. */
export function templateOptions(
  template: SharedUseTemplate,
  current: SharedUseOptions,
): SharedUseOptions {
  if (template === 'tradeShow') return { ...TRADE_SHOW_OPTIONS }
  if (template === 'classroom') return { ...CLASSROOM_OPTIONS }
  return { ...current, demoModeTemplate: 'custom' }
}

/** Disable Prompt only leaves the sample prompts to submit, so it implies them. */
export function normalizeSharedUseOptions(options: SharedUseOptions): SharedUseOptions {
  return options.demoModePromptDisabled ? { ...options, demoModeSamplePrompts: true } : options
}

export function isPresetDisabledByList(options: SharedUseOptions, presetName: string): boolean {
  if (options.demoModeDisabledPresets !== null) {
    return options.demoModeDisabledPresets.includes(presetName)
  }
  return options.demoModeTemplate === 'tradeShow' && !TRADE_SHOW_PRESETS.includes(presetName)
}

/** The explicit disabled list the setup page edits, resolving the template default. */
export function resolvedDisabledPresets(
  options: SharedUseOptions,
  presetNames: readonly string[],
): string[] {
  return presetNames.filter((name) => isPresetDisabledByList(options, name))
}

type SharedUseSession = Pick<SharedUseOptions, 'demoModeEphemeral' | 'demoModeKiosk'> & {
  isDemoModeEnabled: boolean
}

/** Stored data goes to session-scoped siblings that are wiped on start and exit. */
export function isEphemeralSession(settings: SharedUseSession): boolean {
  return settings.isDemoModeEnabled && settings.demoModeEphemeral
}

export function isKioskWindow(settings: SharedUseSession): boolean {
  return settings.isDemoModeEnabled && settings.demoModeKiosk
}

/** What main enforces on the preset catalog and on every ComfyUI run while Shared Use is on. */
export type SharedUseContentPolicy = {
  /** null: the safety checker is not locked. */
  safetyStrength: number | null
  previewDisabled: boolean
  options: SharedUseOptions
}

export function contentPolicyOf(
  settings: { isDemoModeEnabled: boolean } & SharedUseOptions,
): SharedUseContentPolicy | null {
  if (!settings.isDemoModeEnabled) return null
  return {
    safetyStrength: settings.demoModeSafetyLocked ? settings.demoModeSafetyStrength : null,
    previewDisabled: settings.demoModePreviewDisabled,
    options: settings,
  }
}

type WorkflowNode = { inputs?: Record<string, unknown>; _meta?: { title?: string } }
type Workflow = Record<string, WorkflowNode>
type SettingLike = {
  label?: string
  nodeTitle?: string
  nodeInput?: string
  settingName?: string
  defaultValue?: unknown
  modifiable?: boolean
}
type VariantLike = {
  name: string
  replaceWorkflow?: boolean
  overrides?: { settings?: SettingLike[]; comfyUiApiWorkflow?: Workflow }
}
/** Structural view shared by raw preset files and parsed `Preset`s. */
export type PolicyPreset = {
  name: string
  type?: string
  settings?: SettingLike[]
  comfyUiApiWorkflow?: Workflow
  variants?: VariantLike[]
}

export function workflowHasSafetyNode(workflow: Workflow | undefined): boolean {
  return Object.values(workflow ?? {}).some((node) => node?._meta?.title === SAFETY_NODE_TITLE)
}

function variantHasSafetyNode(preset: PolicyPreset, variant: VariantLike): boolean {
  const own = variant.overrides?.comfyUiApiWorkflow
  if (variant.replaceWorkflow && own) return workflowHasSafetyNode(own)
  return workflowHasSafetyNode(preset.comfyUiApiWorkflow) || workflowHasSafetyNode(own)
}

/** Whether the preset as run — its base, or whichever variant is picked — has a safety node. */
export function presetHasSafetyNode(preset: PolicyPreset): boolean {
  if (preset.variants?.length) return preset.variants.some((v) => variantHasSafetyNode(preset, v))
  return workflowHasSafetyNode(preset.comfyUiApiWorkflow)
}

/** One row of the Shared Use setup page's preset list, from main's unfiltered catalog. */
export type SharedUsePresetEntry = {
  name: string
  kind: 'chat' | 'comfy'
  category: string
  /** Chat presets need none; a ComfyUI preset without one cannot run while the checker is locked. */
  hasSafetyNode: boolean
}

const SHOW_PREVIEW_SETTING: SettingLike & Record<string, unknown> = {
  type: 'boolean',
  label: 'Show Preview',
  displayed: true,
  modifiable: false,
  defaultValue: false,
  settingName: 'showPreview',
}

function lockSettings(
  settings: SettingLike[],
  policy: SharedUseContentPolicy,
  lockedLabels: Set<string>,
): SettingLike[] {
  return settings.map((setting) => {
    // The boolean flag shares the strength's "Safety Check" label, so it must not reach the label match.
    if (setting.settingName === 'safetyCheck') {
      return policy.safetyStrength !== null
        ? { ...setting, defaultValue: true, modifiable: false }
        : setting
    }
    const isSafety =
      setting.nodeTitle === SAFETY_NODE_TITLE ||
      (setting.label !== undefined && lockedLabels.has(`safety:${setting.label}`))
    if (isSafety && policy.safetyStrength !== null) {
      return { ...setting, defaultValue: policy.safetyStrength, modifiable: false }
    }
    const isPreview =
      setting.settingName === 'showPreview' ||
      (setting.label !== undefined && lockedLabels.has(`preview:${setting.label}`))
    if (isPreview && policy.previewDisabled) {
      return { ...setting, defaultValue: false, modifiable: false }
    }
    return setting
  })
}

/**
 * The preset as Shared Use shows it, or null when it must be hidden: a disabled preset, or
 * one with no safety node while the checker is locked. Variants without a safety node are
 * dropped, and the safety strength and preview are locked wherever they are declared.
 */
export function applySharedUsePolicyToPreset<T extends PolicyPreset>(
  preset: T,
  policy: SharedUseContentPolicy | null,
): T | null {
  if (!policy) return preset
  if (isPresetDisabledByList(policy.options, preset.name)) return null
  if (preset.type !== 'comfy') return preset
  const safetyLocked = policy.safetyStrength !== null
  if (safetyLocked && !presetHasSafetyNode(preset)) return null

  const lockedLabels = new Set<string>()
  for (const setting of preset.settings ?? []) {
    if (setting.label === undefined) continue
    if (setting.nodeTitle === SAFETY_NODE_TITLE) lockedLabels.add(`safety:${setting.label}`)
    if (setting.settingName === 'showPreview') lockedLabels.add(`preview:${setting.label}`)
  }
  const baseSettings = lockSettings(preset.settings ?? [], policy, lockedLabels)
  if (policy.previewDisabled && !baseSettings.some((s) => s.settingName === 'showPreview')) {
    baseSettings.push({ ...SHOW_PREVIEW_SETTING })
  }
  const variants = preset.variants
    ?.filter((variant) => !safetyLocked || variantHasSafetyNode(preset, variant))
    .map((variant) =>
      variant.overrides?.settings
        ? {
            ...variant,
            overrides: {
              ...variant.overrides,
              settings: lockSettings(variant.overrides.settings, policy, lockedLabels),
            },
          }
        : variant,
    )
  return { ...preset, settings: baseSettings, ...(variants ? { variants } : {}) }
}

export function applySharedUsePolicy<T extends PolicyPreset>(
  presets: T[],
  policy: SharedUseContentPolicy | null,
): T[] {
  if (!policy) return presets
  return presets.flatMap((preset) => applySharedUsePolicyToPreset(preset, policy) ?? [])
}

export type PresetRefusal = 'disabled' | 'no-safety-checker'

export function presetRefusal(
  policy: SharedUseContentPolicy,
  preset: { name: string; type: string; hasSafetyNode: boolean },
): PresetRefusal | null {
  if (isPresetDisabledByList(policy.options, preset.name)) return 'disabled'
  if (policy.safetyStrength !== null && preset.type === 'comfy' && !preset.hasSafetyNode) {
    return 'no-safety-checker'
  }
  return null
}
