import { describe, expect, it } from 'vitest'
import { allowsToolCalling } from '@/lib/toolCallingPolicy'

describe('allowsToolCalling', () => {
  it('allows tools outside Shared Use', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: false })).toBe(true)
  })

  it('refuses tools in Shared Use unless the option allows them', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: true })).toBe(false)
    expect(allowsToolCalling({ isDemoModeEnabled: true, demoModeToolCallingDisabled: true })).toBe(
      false,
    )
    expect(allowsToolCalling({ isDemoModeEnabled: true, demoModeToolCallingDisabled: false })).toBe(
      true,
    )
  })

  it('ignores the option while Shared Use is off', () => {
    expect(allowsToolCalling({ isDemoModeEnabled: false, demoModeToolCallingDisabled: true })).toBe(
      true,
    )
  })

  it('leaves Essentials to the same Shared Use option as every other mode', () => {
    const essentials = { productMode: 'essentials' }
    expect(allowsToolCalling({ ...essentials, isDemoModeEnabled: false })).toBe(true)
    expect(allowsToolCalling({ ...essentials, isDemoModeEnabled: true })).toBe(false)
    expect(
      allowsToolCalling({
        ...essentials,
        isDemoModeEnabled: true,
        demoModeToolCallingDisabled: false,
      }),
    ).toBe(true)
  })
})
