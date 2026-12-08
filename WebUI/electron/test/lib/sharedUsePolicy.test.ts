import { describe, expect, it } from 'vitest'
import {
  CLASSROOM_OPTIONS,
  contentPolicyOf,
  isPresetDisabledByList,
  normalizeSharedUseOptions,
  presetRefusal,
  resolvedDisabledPresets,
  templateOptions,
  TRADE_SHOW_OPTIONS,
} from '@/lib/sharedUsePolicy'

describe('Shared Use templates', () => {
  it('fills Trade-show and Classroom from their presets', () => {
    const current = { ...CLASSROOM_OPTIONS, demoModeKiosk: true }
    expect(templateOptions('tradeShow', current)).toEqual(TRADE_SHOW_OPTIONS)
    expect(templateOptions('classroom', TRADE_SHOW_OPTIONS)).toEqual(CLASSROOM_OPTIONS)
  })

  it('keeps the current toggles when switching to Custom', () => {
    const current = { ...CLASSROOM_OPTIONS, demoModeKiosk: true }
    expect(templateOptions('custom', current)).toEqual({ ...current, demoModeTemplate: 'custom' })
  })

  it('keeps the safety checker and preview locked in Classroom', () => {
    expect(CLASSROOM_OPTIONS).toMatchObject({
      demoModeSafetyLocked: true,
      demoModePreviewDisabled: true,
      demoModeGuidance: false,
      demoModeSamplePrompts: false,
    })
  })

  it('turns sample prompts on when the prompt is disabled', () => {
    const options = { ...CLASSROOM_OPTIONS, demoModePromptDisabled: true }
    expect(normalizeSharedUseOptions(options).demoModeSamplePrompts).toBe(true)
  })
})

describe('disabled presets', () => {
  it('limits Trade-show without its own list to the curated presets', () => {
    expect(isPresetDisabledByList(TRADE_SHOW_OPTIONS, 'Draft Image')).toBe(false)
    expect(isPresetDisabledByList(TRADE_SHOW_OPTIONS, 'LTX-Video')).toBe(true)
  })

  it('disables nothing by default outside Trade-show', () => {
    const custom = { ...TRADE_SHOW_OPTIONS, demoModeTemplate: 'custom' as const }
    expect(isPresetDisabledByList(custom, 'LTX-Video')).toBe(false)
  })

  it('follows an explicit list over the template default', () => {
    const options = { ...TRADE_SHOW_OPTIONS, demoModeDisabledPresets: ['Draft Image'] }
    expect(isPresetDisabledByList(options, 'Draft Image')).toBe(true)
    expect(isPresetDisabledByList(options, 'LTX-Video')).toBe(false)
  })

  it('resolves the template default into the list the setup page edits', () => {
    expect(resolvedDisabledPresets(TRADE_SHOW_OPTIONS, ['Draft Image', 'Colorize'])).toEqual([
      'Colorize',
    ])
  })
})

describe('content policy', () => {
  it('is absent while Shared Use is off', () => {
    expect(contentPolicyOf({ ...TRADE_SHOW_OPTIONS, isDemoModeEnabled: false })).toBeNull()
  })

  it('carries the locked strength, or null when the checker is not locked', () => {
    const on = { ...CLASSROOM_OPTIONS, isDemoModeEnabled: true }
    expect(contentPolicyOf(on)?.safetyStrength).toBe(0.93)
    expect(contentPolicyOf({ ...on, demoModeSafetyLocked: false })?.safetyStrength).toBeNull()
  })

  it('refuses ComfyUI presets without a safety node only while the checker is locked', () => {
    const on = { ...CLASSROOM_OPTIONS, isDemoModeEnabled: true }
    const colorize = { name: 'Colorize', type: 'comfy', hasSafetyNode: false }
    const chat = { name: 'Assistant', type: 'chat', hasSafetyNode: false }
    expect(presetRefusal(contentPolicyOf(on)!, colorize)).toBe('no-safety-checker')
    expect(presetRefusal(contentPolicyOf(on)!, chat)).toBeNull()
    const unlocked = contentPolicyOf({ ...on, demoModeSafetyLocked: false })!
    expect(presetRefusal(unlocked, colorize)).toBeNull()
  })

  it('refuses a disabled preset before anything else', () => {
    const on = { ...CLASSROOM_OPTIONS, isDemoModeEnabled: true, demoModeDisabledPresets: ['X'] }
    expect(
      presetRefusal(contentPolicyOf(on)!, { name: 'X', type: 'comfy', hasSafetyNode: true }),
    ).toBe('disabled')
  })
})
