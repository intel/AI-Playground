import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

vi.mock('@/assets/js/store/i18n', () => ({ useI18N: () => ({ state: {} }) }))
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report: vi.fn() }) }))
vi.mock('@/assets/js/store/demoModeDefaults', () => ({ applyDemoModeExplicitDefaults: vi.fn() }))

import { useDemoMode } from '@/assets/js/store/demoMode'
import { CLASSROOM_OPTIONS, TRADE_SHOW_OPTIONS, type SharedUseOptions } from '@/lib/sharedUsePolicy'

function settings(enabled: boolean, options: SharedUseOptions) {
  return {
    isDemoModeEnabled: enabled,
    demoModeResetInSeconds: null,
    demoModePasscode: 'x',
    source: 'user',
    sharedInstall: false,
    profile: null,
    ...options,
  }
}

async function storeWith(enabled: boolean, options: SharedUseOptions) {
  const payload = settings(enabled, options)
  vi.stubGlobal('window', {
    electronAPI: { getDemoModeSettings: vi.fn(async () => payload) },
    setTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  const store = useDemoMode()
  await store.refreshFromMainConfig()
  return store
}

function flags(store: ReturnType<typeof useDemoMode>) {
  return {
    guidance: store.guidance,
    showSamplePrompts: store.showSamplePrompts,
    kiosk: store.kiosk,
    lockSettings: store.lockSettings,
    allowAttachments: store.allowAttachments,
    ephemeral: store.ephemeral,
    promptLocked: store.promptLocked,
  }
}

describe('demoMode store flags', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('Trade-show keeps today’s demo: everything on, attachments off', async () => {
    expect(flags(await storeWith(true, TRADE_SHOW_OPTIONS))).toEqual({
      guidance: true,
      showSamplePrompts: true,
      kiosk: true,
      lockSettings: true,
      allowAttachments: false,
      ephemeral: true,
      promptLocked: false,
    })
  })

  it('Classroom drops the guidance and the kiosk but keeps the locks', async () => {
    expect(flags(await storeWith(true, CLASSROOM_OPTIONS))).toEqual({
      guidance: false,
      showSamplePrompts: false,
      kiosk: false,
      lockSettings: true,
      allowAttachments: true,
      ephemeral: true,
      promptLocked: false,
    })
  })

  it('nothing applies while Shared Use is off, whatever the stored options say', async () => {
    expect(
      flags(await storeWith(false, { ...TRADE_SHOW_OPTIONS, demoModePromptDisabled: true })),
    ).toEqual({
      guidance: false,
      showSamplePrompts: false,
      kiosk: false,
      lockSettings: false,
      allowAttachments: true,
      ephemeral: false,
      promptLocked: false,
    })
  })

  it('carries the options into the setup draft', async () => {
    const store = await storeWith(true, CLASSROOM_OPTIONS)
    expect(store.savedSetup.options).toEqual(CLASSROOM_OPTIONS)
  })
  it('saves a draft whose preset list is reactive, as IPC needs a cloneable value', async () => {
    const store = await storeWith(true, CLASSROOM_OPTIONS)
    const save = vi.fn(async (update: unknown) => {
      structuredClone(update)
      return { success: true as const, enteredDemoMode: true }
    })
    window.electronAPI.demoMode = { save } as unknown as typeof window.electronAPI.demoMode
    const draft = reactive({
      options: { ...CLASSROOM_OPTIONS, demoModeDisabledPresets: ['Upscale'] },
    })
    const saved = await store.saveConfig({
      isDemoModeEnabled: true,
      demoModeResetInSeconds: null,
      ...draft.options,
    })
    expect(saved).toEqual({ success: true, enteredDemoMode: true })
    expect(save.mock.calls[0][0]).toMatchObject({ demoModeDisabledPresets: ['Upscale'] })
  })
})
