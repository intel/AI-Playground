import {
  applySharedUsePolicy,
  applySharedUsePolicyToPreset,
  contentPolicyOf,
  isPresetDisabledByList,
  presetHasSafetyNode,
  SAFETY_NODE_TITLE,
  workflowHasSafetyNode,
  type PolicyPreset,
  type SharedUseContentPolicy,
  type SharedUsePresetEntry,
} from '@/lib/sharedUsePolicy'
import { findKeysByTitle } from '@/lib/comfyWorkflow'
import type { ComfyInput, ComfyUiPreset, ComfyUIApiWorkflow } from '@/lib/presetSchemas'
import type { LocalSettings } from '../kernel/localSettings'
import type { DemoPresetOverrides } from '../persist/demoProfile'
import { resolveComfyEntry, type PresetCatalog, type PresetFile } from './catalog'
import type { ArtifactRunInput } from './workflowRewrite'

export function sharedUsePolicyOf(settings: LocalSettings): SharedUseContentPolicy | null {
  return contentPolicyOf(settings)
}

/** Preset files as the renderer may see them; files that fail to parse pass through to its own validation. */
export function applySharedUsePolicyToFiles(
  files: PresetFile[],
  policy: SharedUseContentPolicy | null,
): PresetFile[] {
  if (!policy) return files
  return files.flatMap((file) => {
    let parsed: PolicyPreset
    try {
      parsed = JSON.parse(file.content)
    } catch {
      return [file]
    }
    const patched = applySharedUsePolicyToPreset(parsed, policy)
    return patched ? [{ ...file, content: JSON.stringify(patched) }] : []
  })
}

type OverridableSetting = { label?: string } & Record<string, unknown>
type OverridablePreset = {
  name?: string
  settings?: OverridableSetting[]
  variants?: { overrides?: { settings?: OverridableSetting[] } }[]
}

function overrideSettings(
  settings: OverridableSetting[] | undefined,
  patches: DemoPresetOverrides[string]['settings'],
): OverridableSetting[] | undefined {
  return settings?.map((setting) => {
    const patch = setting.label ? patches[setting.label] : undefined
    return patch ? { ...setting, ...patch } : setting
  })
}

/** The profile's per-preset tweaks (locked demo images and the like), keyed by setting label. */
export function applyDemoPresetOverrides(
  files: PresetFile[],
  overrides: DemoPresetOverrides | undefined,
): PresetFile[] {
  if (!overrides || Object.keys(overrides).length === 0) return files
  return files.map((file) => {
    let parsed: OverridablePreset
    try {
      parsed = JSON.parse(file.content)
    } catch {
      return file
    }
    const patches = parsed.name ? overrides[parsed.name]?.settings : undefined
    if (!patches) return file
    const patched: OverridablePreset = {
      ...parsed,
      settings: overrideSettings(parsed.settings, patches),
      variants: parsed.variants?.map((variant) =>
        variant.overrides?.settings
          ? {
              ...variant,
              overrides: {
                ...variant.overrides,
                settings: overrideSettings(variant.overrides.settings, patches),
              },
            }
          : variant,
      ),
    }
    return { ...file, content: JSON.stringify(patched) }
  })
}

/** Preset files for the window: the content policy, then the profile's tweaks when guidance is on. */
export function presetFilesForWindow(
  files: PresetFile[],
  settings: LocalSettings,
  profile: { presetOverrides?: DemoPresetOverrides } | null,
): PresetFile[] {
  const filtered = applySharedUsePolicyToFiles(files, sharedUsePolicyOf(settings))
  if (!settings.isDemoModeEnabled || !settings.demoModeGuidance) return filtered
  return applyDemoPresetOverrides(filtered, profile?.presetOverrides)
}

export type SharedUseRunRequest = {
  preset: ComfyUiPreset
  variant?: string
  inputs: ArtifactRunInput[]
  showPreview?: boolean
}

export type SharedUseRunDecision =
  | {
      ok: true
      preset: ComfyUiPreset
      inputs: ArtifactRunInput[]
      showPreview?: boolean
      /** Main's own entry the graph came from; set only while the safety checker is locked. */
      trusted?: ComfyUiPreset
    }
  | { ok: false; error: string }

function trustedEntry(
  catalog: PresetCatalog,
  name: string,
  variant: string | undefined,
): ComfyUiPreset | null {
  const base = catalog.comfy.get(name)
  if (!base) return null
  if (variant && base.variants?.length && !base.variants.some((v) => v.name === variant)) {
    return null
  }
  return resolveComfyEntry(catalog, name, variant)
}

function safetyInputOf(preset: ComfyUiPreset): ComfyInput | undefined {
  return preset.settings.find(
    (s): s is ComfyInput => 'nodeTitle' in s && s.nodeTitle === SAFETY_NODE_TITLE,
  )
}

/**
 * What a run may execute while Shared Use is on. With the safety checker locked the graph is
 * main's own catalog entry, never the one the request carried, and only the inputs that entry
 * declares get through — so nothing sent from the window can re-wire or re-tune the checker.
 * `catalog` is the policy-filtered one.
 */
export function enforceSharedUseOnRun(
  request: SharedUseRunRequest,
  policy: SharedUseContentPolicy | null,
  catalog: PresetCatalog | null,
): SharedUseRunDecision {
  const showPreview = policy?.previewDisabled ? false : request.showPreview
  if (!policy) return { ok: true, preset: request.preset, inputs: request.inputs, showPreview }
  const name = request.preset.name
  if (isPresetDisabledByList(policy.options, name)) {
    return { ok: false, error: `"${name}" is turned off in Shared Use Mode.` }
  }
  if (policy.safetyStrength === null) {
    return { ok: true, preset: request.preset, inputs: request.inputs, showPreview }
  }
  const trusted = catalog ? trustedEntry(catalog, name, request.variant) : null
  if (!trusted || !workflowHasSafetyNode(trusted.comfyUiApiWorkflow)) {
    return {
      ok: false,
      error: `"${name}" has no safety checker, so it is not available in Shared Use Mode.`,
    }
  }
  const declared = new Set(
    trusted.settings
      .filter((s): s is ComfyInput => 'nodeTitle' in s && s.nodeTitle !== SAFETY_NODE_TITLE)
      .map((s) => `${s.nodeTitle}\u0000${s.nodeInput}`),
  )
  const inputs = request.inputs.filter((input) =>
    declared.has(`${input.nodeTitle}\u0000${input.nodeInput}`),
  )
  return {
    ok: true,
    preset: trusted,
    inputs,
    showPreview,
    trusted,
  }
}

/** Sets the locked strength on every safety node after the rewrite, restoring its other inputs. */
export function lockSafetyStrength(
  workflow: ComfyUIApiWorkflow,
  trusted: ComfyUiPreset,
  strength: number,
): void {
  const nodeInput = safetyInputOf(trusted)?.nodeInput
  for (const key of findKeysByTitle(workflow, SAFETY_NODE_TITLE)) {
    const original = trusted.comfyUiApiWorkflow[key]
    const node = workflow[key]
    if (!node) continue
    const inputs = { ...(original?.inputs ?? node.inputs) } as Record<string, unknown>
    const target = nodeInput ?? ('b' in inputs ? 'b' : 'value')
    node.inputs = { ...inputs, [target]: strength } as typeof node.inputs
  }
}

export function listSharedUsePresets(catalog: PresetCatalog): SharedUsePresetEntry[] {
  const chat = [...catalog.chat.values()].map((preset) => ({
    name: preset.name,
    kind: 'chat' as const,
    category: preset.category ?? 'chat',
    hasSafetyNode: true,
  }))
  const comfy = [...catalog.comfy.values()].map((preset) => ({
    name: preset.name,
    kind: 'comfy' as const,
    category: preset.category ?? '',
    hasSafetyNode: presetHasSafetyNode(preset),
  }))
  return [...chat, ...comfy]
}

export function applySharedUsePolicyToCatalog(
  catalog: PresetCatalog,
  policy: SharedUseContentPolicy | null,
): PresetCatalog {
  if (!policy) return catalog
  return {
    comfy: new Map(
      applySharedUsePolicy([...catalog.comfy.values()], policy).map((p) => [p.name, p]),
    ),
    chat: new Map(applySharedUsePolicy([...catalog.chat.values()], policy).map((p) => [p.name, p])),
  }
}
