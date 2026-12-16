import { describe, expect, it } from 'vitest'
import { ModelSchema } from '@/types/shared'
import {
  CAPABILITIES,
  capabilityState,
  modelPassesCapabilityFilters,
} from '@/assets/js/capabilities'

describe('agentic capability filter', () => {
  it('phrases the missing-capability tip as a sentence', () => {
    const agentic = CAPABILITIES.find((cap) => cap.key === 'agentic')
    expect(agentic?.lacksTooltip).toBe('This model is not reliable at multi-step tool use.')
  })

  it('keeps a verified flag, and for agentic an unknown one too, but drops an explicit no', () => {
    expect(modelPassesCapabilityFilters({ supportsAgentic: true }, ['agentic'])).toBe(true)
    expect(modelPassesCapabilityFilters({ supportsAgentic: false }, ['agentic'])).toBe(false)
    expect(modelPassesCapabilityFilters({}, ['agentic'])).toBe(true)
    expect(modelPassesCapabilityFilters({ supportsAgentic: true }, [])).toBe(true)
    expect(
      modelPassesCapabilityFilters({ supportsAgentic: true, supportsVision: true }, [
        'agentic',
        'vision',
      ]),
    ).toBe(true)
    expect(modelPassesCapabilityFilters({ supportsAgentic: true }, ['agentic', 'vision'])).toBe(
      false,
    )
  })

  it('requires a verified yes for every capability but agentic', () => {
    expect(modelPassesCapabilityFilters({}, ['vision'])).toBe(false)
    expect(modelPassesCapabilityFilters({ supportsVision: true }, ['vision'])).toBe(true)
    expect(modelPassesCapabilityFilters({ supportsToolCalling: false }, ['tools'])).toBe(false)
    expect(modelPassesCapabilityFilters(undefined, ['agentic'])).toBe(true)
    expect(modelPassesCapabilityFilters(undefined, ['vision'])).toBe(false)
  })

  it('keeps supportsAgentic through ModelSchema', () => {
    const parsed = ModelSchema.parse({
      name: 'org/Model',
      type: 'llamaCPP',
      supportsAgentic: true,
      supportsCoding: false,
      notARealField: true,
    })
    expect(parsed.supportsAgentic).toBe(true)
    expect(parsed.supportsCoding).toBe(false)
    expect(parsed).not.toHaveProperty('notARealField')
  })
})

describe('capabilityState', () => {
  it('maps the tri-state flag: true is yes, false is no, undefined is unknown', () => {
    expect(capabilityState({ supportsAgentic: true }, 'supportsAgentic')).toBe('yes')
    expect(capabilityState({ supportsAgentic: false }, 'supportsAgentic')).toBe('no')
    expect(capabilityState({}, 'supportsAgentic')).toBe('unknown')
    expect(capabilityState(undefined, 'supportsVision')).toBe('unknown')
    expect(capabilityState(null, 'supportsVision')).toBe('unknown')
  })

  it('treats a missing model as unknown, never as a lack', () => {
    for (const cap of CAPABILITIES) {
      expect(capabilityState(undefined, cap.flag)).toBe('unknown')
    }
  })
})
