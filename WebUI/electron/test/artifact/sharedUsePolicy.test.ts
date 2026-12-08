import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))

import { buildPresetCatalog, type PresetFile } from '../../artifact/catalog'
import {
  applySharedUsePolicyToCatalog,
  applySharedUsePolicyToFiles,
  enforceSharedUseOnRun,
  listSharedUsePresets,
  lockSafetyStrength,
  presetFilesForWindow,
} from '../../artifact/sharedUsePolicy'
import { LocalSettingsSchema } from '../../kernel/localSettings'
import { DemoProfileSchema } from '../../persist/demoProfile'
import {
  CLASSROOM_OPTIONS,
  contentPolicyOf,
  TRADE_SHOW_OPTIONS,
  type SharedUseOptions,
} from '@/lib/sharedUsePolicy'
import { devPresets } from '@/lib/devPresetWorkflows'
import { findKeysByTitle } from '@/lib/comfyWorkflow'
import type { ComfyInput, ComfyUiPreset, Setting } from '@/lib/presetSchemas'

const presetsDir = path.resolve(__dirname, '../../../../modes/base/presets')

function bundledFiles(): PresetFile[] {
  return fs
    .readdirSync(presetsDir)
    .filter((file) => file.endsWith('.json') && !file.startsWith('_'))
    .map((file) => ({
      content: fs.readFileSync(path.join(presetsDir, file), 'utf-8'),
      image: null,
    }))
}

function policy(options: SharedUseOptions) {
  return contentPolicyOf({ ...options, isDemoModeEnabled: true })
}

function namesOf(files: PresetFile[]): string[] {
  return files.map((file) => JSON.parse(file.content).name).sort()
}

function safetyInput(preset: ComfyUiPreset): ComfyInput | undefined {
  return preset.settings.find(
    (s): s is ComfyInput => 'nodeTitle' in s && s.nodeTitle === 'SafetyCheckerStrength',
  )
}

function previewSetting(preset: ComfyUiPreset): Setting | undefined {
  return preset.settings.find((s) => 'settingName' in s && s.settingName === 'showPreview')
}

describe('applySharedUsePolicyToFiles on the bundled presets', () => {
  it('passes everything through while Shared Use is off', () => {
    const files = bundledFiles()
    expect(applySharedUsePolicyToFiles(files, null)).toBe(files)
  })

  it('reduces Trade-show to the curated presets that carry a safety checker', () => {
    expect(
      namesOf(applySharedUsePolicyToFiles(bundledFiles(), policy(TRADE_SHOW_OPTIONS))),
    ).toEqual([
      'Assistant',
      'Draft Image',
      'Edit by Prompt 2',
      'HD Image',
      'Inpaint',
      'Outpaint',
      'Pro 2 Image',
      'Pro Image',
      'Sketch to Photo',
    ])
  })

  it('keeps every chat preset and every safe ComfyUI preset in a Classroom', () => {
    const names = namesOf(applySharedUsePolicyToFiles(bundledFiles(), policy(CLASSROOM_OPTIONS)))
    expect(names).toEqual(expect.arrayContaining(['Assistant', 'Draft Image', 'Edit By Prompt']))
    for (const unsafe of [
      'Image To 3D Model',
      'Colorize',
      'Change Face',
      'LTX-2.3-i2v',
      'LTX-2.3',
      'LTX-Video',
      'Wan2.1-VACE',
      'Wan2.2-14B-i2v',
      'Pixel3D-Trellis',
      'Upscale',
    ]) {
      expect(names).not.toContain(unsafe)
    }
  })

  it('shows unsafe presets again once the safety checker is unlocked', () => {
    const unlocked = { ...CLASSROOM_OPTIONS, demoModeSafetyLocked: false }
    const names = namesOf(applySharedUsePolicyToFiles(bundledFiles(), policy(unlocked)))
    expect(names).toEqual(expect.arrayContaining(['LTX-Video', 'Upscale', 'Colorize']))
  })

  it('drops the admin-disabled presets', () => {
    const options = { ...CLASSROOM_OPTIONS, demoModeDisabledPresets: ['Draft Image', 'Assistant'] }
    const names = namesOf(applySharedUsePolicyToFiles(bundledFiles(), policy(options)))
    expect(names).not.toContain('Draft Image')
    expect(names).not.toContain('Assistant')
    expect(names).toContain('HD Image')
  })
})

describe('applySharedUsePolicyToCatalog', () => {
  const catalog = () => buildPresetCatalog(bundledFiles(), { includeDevPresets: true })

  it('locks the strength and the preview on every remaining ComfyUI preset', () => {
    const options = { ...CLASSROOM_OPTIONS, demoModeSafetyStrength: 0.8 }
    const patched = applySharedUsePolicyToCatalog(catalog(), policy(options))
    expect(patched.comfy.size).toBeGreaterThan(0)
    for (const preset of patched.comfy.values()) {
      expect(safetyInput(preset)).toMatchObject({ defaultValue: 0.8, modifiable: false })
      expect(previewSetting(preset)).toMatchObject({ defaultValue: false, modifiable: false })
    }
  })

  it('locks the boolean safetyCheck flag on, not to the strength sharing its label', () => {
    const patched = applySharedUsePolicyToCatalog(catalog(), policy(CLASSROOM_OPTIONS))
    const flags = [...patched.comfy.values()].flatMap((preset) =>
      [preset.settings, ...(preset.variants ?? []).map((v) => v.overrides?.settings ?? [])]
        .flat()
        .filter((s) => 'settingName' in s && s.settingName === 'safetyCheck'),
    )
    expect(flags.length).toBeGreaterThan(0)
    for (const flag of flags) expect(flag).toMatchObject({ defaultValue: true, modifiable: false })
  })

  it('drops variants whose workflow has no safety node', () => {
    const patched = applySharedUsePolicyToCatalog(catalog(), policy(CLASSROOM_OPTIONS))
    const draft = patched.comfy.get('Draft Image')!
    expect(draft.variants?.map((v) => v.name)).toEqual(['Fast', 'Standard'])
    const outpaint = patched.comfy.get('Outpaint')!
    expect(outpaint.variants?.map((v) => v.name)).toEqual(['Draft', 'HD'])
  })

  it('keeps the strength editable when only the preview is locked', () => {
    const options = { ...CLASSROOM_OPTIONS, demoModeSafetyLocked: false }
    const patched = applySharedUsePolicyToCatalog(catalog(), policy(options))
    expect(safetyInput(patched.comfy.get('Draft Image')!)).toMatchObject({ modifiable: true })
    expect(previewSetting(patched.comfy.get('Draft Image')!)).toMatchObject({ modifiable: false })
  })

  it('keeps the dummy image and edit workflows, which carry a safety stand-in', () => {
    const patched = applySharedUsePolicyToCatalog(catalog(), policy(CLASSROOM_OPTIONS))
    expect(patched.comfy.has('Dummy Image (test)')).toBe(true)
    expect(patched.comfy.has('Dummy Edit (test)')).toBe(true)
    expect(patched.comfy.has('Dummy Video (test)')).toBe(false)
    expect(devPresets.find((p) => p.name === 'Dummy Image (test)')).toBeDefined()
  })
})

describe('enforceSharedUseOnRun on the bundled catalog', () => {
  const classroom = policy(CLASSROOM_OPTIONS)
  const trusted = () =>
    applySharedUsePolicyToCatalog(
      buildPresetCatalog(bundledFiles(), { includeDevPresets: true }),
      classroom,
    )
  const draft = () => buildPresetCatalog(bundledFiles(), {}).comfy.get('Draft Image')!

  it('accepts a variant that keeps the safety checker and runs its graph', () => {
    const decision = enforceSharedUseOnRun(
      { preset: draft(), variant: 'Standard', inputs: [], showPreview: true },
      classroom,
      trusted(),
    )
    expect(decision).toMatchObject({ ok: true, showPreview: false })
    if (!decision.ok) return
    expect(decision.trusted?.comfyUiApiWorkflow).toEqual(decision.preset.comfyUiApiWorkflow)
  })

  it.each(['OpenVINO Standard', 'Made Up'])('refuses the %s variant', (variant) => {
    const decision = enforceSharedUseOnRun(
      { preset: draft(), variant, inputs: [] },
      classroom,
      trusted(),
    )
    expect(decision).toMatchObject({ ok: false, error: expect.stringMatching(/safety checker/) })
  })

  it('refuses everything while the trusted catalog is unavailable', () => {
    expect(enforceSharedUseOnRun({ preset: draft(), inputs: [] }, classroom, null)).toMatchObject({
      ok: false,
    })
  })

  it('restores the safety node and sets the locked strength after a rewrite', () => {
    const entry = trusted().comfy.get('Draft Image')!
    const workflow = structuredClone(entry.comfyUiApiWorkflow)
    const [key] = findKeysByTitle(workflow, 'SafetyCheckerStrength')
    workflow[key].inputs = { op: 'Add', a: 0, b: 0 }
    lockSafetyStrength(workflow, entry, 0.75)
    expect(workflow[key].inputs).toEqual({ op: 'Sub', a: 1, b: 0.75 })
  })
})

describe('listSharedUsePresets', () => {
  it('lists every preset, unfiltered, with whether it can run under a locked checker', () => {
    const entries = listSharedUsePresets(buildPresetCatalog(bundledFiles(), {}))
    const byName = new Map(entries.map((entry) => [entry.name, entry]))
    expect(byName.get('Assistant')).toMatchObject({ kind: 'chat', hasSafetyNode: true })
    expect(byName.get('Draft Image')).toMatchObject({ kind: 'comfy', hasSafetyNode: true })
    expect(byName.get('Upscale')).toMatchObject({ kind: 'comfy', hasSafetyNode: false })
    expect(entries.length).toBe(bundledFiles().length)
  })
})

describe('presetFilesForWindow', () => {
  const profile = DemoProfileSchema.parse(
    JSON.parse(
      fs.readFileSync(path.resolve(presetsDir, '../../studio/demo/_profile.json'), 'utf-8'),
    ),
  )
  const settingOf = (files: PresetFile[], preset: string, label: string) =>
    files
      .map((file) => JSON.parse(file.content))
      .find((p) => p.name === preset)
      ?.settings.find((s: { label?: string }) => s.label === label)

  it('locks the preloaded demo images while guidance is on', () => {
    const settings = LocalSettingsSchema.parse({ ...TRADE_SHOW_OPTIONS, isDemoModeEnabled: true })
    const files = presetFilesForWindow(bundledFiles(), settings, profile)
    expect(settingOf(files, 'Sketch to Photo', 'Reference Image').modifiable).toBe(false)
    expect(settingOf(files, 'Inpaint', 'Input Image').modifiable).toBe(false)
    expect(settingOf(files, 'Edit by Prompt 2', 'Reference Image (2)').modifiable).toBe(false)
  })

  it('leaves the images editable in a Classroom, which has no guidance', () => {
    const settings = LocalSettingsSchema.parse({ ...CLASSROOM_OPTIONS, isDemoModeEnabled: true })
    const files = presetFilesForWindow(bundledFiles(), settings, profile)
    expect(settingOf(files, 'Sketch to Photo', 'Reference Image').modifiable).toBe(true)
    expect(settingOf(files, 'Inpaint', 'Input Image').modifiable).toBe(true)
  })

  it('passes the files through untouched while Shared Use is off', () => {
    const files = bundledFiles()
    const settings = LocalSettingsSchema.parse({ isDemoModeEnabled: false })
    expect(presetFilesForWindow(files, settings, profile)).toEqual(files)
  })
})
