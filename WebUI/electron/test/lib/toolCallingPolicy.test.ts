import { describe, expect, it } from 'vitest'
import { allowsToolCalling } from '@/lib/toolCallingPolicy'

describe('allowsToolCalling', () => {
  it('allows tools in Studio and NVIDIA mode outside Shared Use', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: false, productMode: 'studio' })).toBe(true)
    expect(allowsToolCalling({ isDemoModeEnabled: false, productMode: 'nvidia' })).toBe(true)
    expect(allowsToolCalling({ isDemoModeEnabled: false })).toBe(true)
  })

  it('refuses tools in Essentials, whatever Shared Use says', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: false, productMode: 'essentials' })).toBe(false)
    expect(
      allowsToolCalling({
        isDemoModeEnabled: true,
        demoModeToolCallingDisabled: false,
        productMode: 'essentials',
      }),
    ).toBe(false)
  })

  it('refuses tools in Shared Use unless the option allows them', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: true, productMode: 'studio' })).toBe(false)
    expect(allowsToolCalling({ isDemoModeEnabled: true, demoModeToolCallingDisabled: true })).toBe(
      false,
    )
    expect(
      allowsToolCalling({
        isDemoModeEnabled: true,
        demoModeToolCallingDisabled: false,
        productMode: 'studio',
      }),
    ).toBe(true)
  })

  it('ignores the option while Shared Use is off', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: false, demoModeToolCallingDisabled: true })).toBe(
      true,
    )
  })
})
