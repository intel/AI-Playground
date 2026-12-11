import { describe, expect, it } from 'vitest'
import { phisonPresetHidden, requiredServiceGate } from './presetServiceGate'

describe('phisonPresetHidden', () => {
  const aidaptiv = { requiresPhison: true, requiresService: 'sdcpp-backend' }
  const installed = [{ serviceName: 'sdcpp-backend', status: 'notYetStarted' }]
  const ctx = (over: Partial<Parameters<typeof phisonPresetHidden>[1]> = {}) => ({
    phisonSsdDetected: true,
    services: installed,
    disabledBackends: [],
    ...over,
  })

  it('never hides a preset that does not require Phison', () => {
    const plain = { requiresService: 'sdcpp-backend' }
    expect(phisonPresetHidden(plain, ctx({ phisonSsdDetected: false, services: [] }))).toBe(false)
    expect(phisonPresetHidden({}, ctx({ phisonSsdDetected: false }))).toBe(false)
  })

  it('hides a Phison preset without a Phison SSD', () => {
    expect(phisonPresetHidden(aidaptiv, ctx({ phisonSsdDetected: false }))).toBe(true)
    expect(phisonPresetHidden({ requiresPhison: true }, ctx({ phisonSsdDetected: false }))).toBe(
      true,
    )
  })

  it('hides it while the sd.cpp component is not installed', () => {
    const notInstalled = [{ serviceName: 'sdcpp-backend', status: 'notInstalled' }]
    expect(phisonPresetHidden(aidaptiv, ctx({ services: notInstalled }))).toBe(true)
    expect(phisonPresetHidden(aidaptiv, ctx({ services: [] }))).toBe(true)
  })

  it('hides it when the installed component is switched off in the setup wizard', () => {
    expect(phisonPresetHidden(aidaptiv, ctx({ disabledBackends: ['sdcpp-backend'] }))).toBe(true)
    expect(phisonPresetHidden(aidaptiv, ctx({ disabledBackends: ['llamacpp-backend'] }))).toBe(
      false,
    )
  })

  it('shows it once the component is installed and on, running or not', () => {
    for (const status of ['notYetStarted', 'running', 'stopped']) {
      const services = [{ serviceName: 'sdcpp-backend', status }]
      expect(phisonPresetHidden(aidaptiv, ctx({ services }))).toBe(false)
    }
  })

  it('needs only the SSD for a Phison preset without a required service', () => {
    expect(phisonPresetHidden({ requiresPhison: true }, ctx({ services: [] }))).toBe(false)
  })
})

const name = (s: string) => (s === 'sdcpp-backend' ? 'sd.cpp with Phison Pascari aiDAPTIV' : s)

describe('requiredServiceGate', () => {
  it('lets a preset without a required service through', () => {
    expect(requiredServiceGate(undefined, [], name)).toEqual({ enabled: true })
  })

  it('greys the preset out while the service is not installed, and says where to install it', () => {
    const notInstalled = [{ serviceName: 'sdcpp-backend', status: 'notInstalled' }]
    for (const services of [[], notInstalled]) {
      expect(requiredServiceGate('sdcpp-backend', services, name)).toEqual({
        enabled: false,
        reason: 'Install sd.cpp with Phison Pascari aiDAPTIV on the Setup page to use this preset.',
      })
    }
  })

  it('enables the preset once the service is installed, running or not', () => {
    for (const status of ['running', 'stopped']) {
      const services = [{ serviceName: 'sdcpp-backend', status }]
      expect(requiredServiceGate('sdcpp-backend', services, name).enabled).toBe(true)
    }
  })
})
