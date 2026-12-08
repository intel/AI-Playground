import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useErrors } from './errors'
import { useI18N } from './i18n'
import { applyDemoModeExplicitDefaults } from './demoModeDefaults'
import { createAppError } from '@/assets/js/errors/appError'
import { isHashedDemoPasscode, verifyDemoPasscode } from '@/lib/demoPasscode'
import { FALLBACK_SAMPLE_PROMPTS } from '@/lib/demoSamplePrompts'
import {
  pickSharedUseOptions,
  TRADE_SHOW_OPTIONS,
  type SharedUseOptions,
} from '@/lib/sharedUsePolicy'
import type { DemoConfigUpdate } from '@/types/demoModeIpc'
import type { IpcFail, IpcOk } from '@/types/ipcChannels'

export type DemoButtonId =
  | 'mode-button-chat'
  // Not part of the guided demo (no notification dot / tour step): the kiosk demo
  // profiles don't enable the Audio mode. Listed so the mode button's help id is typed.
  | 'mode-button-audio'
  | 'mode-button-imageGen'
  | 'mode-button-imageEdit'
  | 'mode-button-video'
  | 'camera-button'
  | 'microphone-button'
  | 'app-settings-button'
  | 'advanced-settings-button'
  | 'plus-icon'

export const FALLBACK_NOTIFICATION_DOT_BUTTONS: DemoButtonId[] = [
  'mode-button-chat',
  'mode-button-imageGen',
  'mode-button-imageEdit',
  'camera-button',
  'microphone-button',
  'app-settings-button',
  'advanced-settings-button',
  'plus-icon',
]

const FALLBACK_ENABLED_MODES: ModeType[] = ['chat', 'agent', 'imageGen', 'imageEdit', 'video']

function createInitialVisitedState(
  notificationDotButtons: DemoButtonId[],
  enabledModes: ModeType[],
): Record<DemoButtonId, boolean> {
  const state = Object.fromEntries(notificationDotButtons.map((id) => [id, false])) as Record<
    DemoButtonId,
    boolean
  >
  const modeButtonPrefix = 'mode-button-'
  for (const id of notificationDotButtons) {
    if (id.startsWith(modeButtonPrefix)) {
      const mode = id.slice(modeButtonPrefix.length) as ModeType
      if (!enabledModes.includes(mode)) {
        state[id] = true
      }
    }
  }
  return state
}

export type DemoModeSetup = {
  enabled: boolean
  resetInSeconds: number | null
  options: SharedUseOptions
}

type ExplicitDefaultsState = 'idle' | 'applying' | 'applied'

type DriverJsComponent = {
  triggerFirstTimeHelp: (buttonId: DemoButtonId) => void
}

let driverJsRef: DriverJsComponent | null = null

export const useDemoMode = defineStore('demoMode', () => {
  // NOTE: Demo mode UI strings (tour text, sample prompts, dialog labels) are intentionally
  // English-only. Demo mode targets trade-show kiosks where English is the expected language.
  // Existing DEMO_* keys in en-US.json are legacy and unused by the current driver.js tour.
  const errors = useErrors()
  const i18n = useI18N()
  const enabled = ref(false)
  const profile = ref<DemoProfile | null>(null)
  const explicitDefaultsState = ref<ExplicitDefaultsState>('idle')
  const visitedButtons = ref<Record<DemoButtonId, boolean>>(
    createInitialVisitedState(FALLBACK_NOTIFICATION_DOT_BUTTONS, FALLBACK_ENABLED_MODES),
  )
  const showResetDialog = ref(false)
  const tourOpen = ref(false)

  const samplePrompts = computed(() => profile.value?.samplePrompts ?? FALLBACK_SAMPLE_PROMPTS)

  const notificationDotButtonIds = computed<DemoButtonId[]>(
    () =>
      (profile.value?.notificationDotButtons as DemoButtonId[]) ??
      FALLBACK_NOTIFICATION_DOT_BUTTONS,
  )

  function markAsVisited(buttonId: DemoButtonId) {
    visitedButtons.value[buttonId] = true
  }

  function isVisited(buttonId: DemoButtonId): boolean {
    return visitedButtons.value[buttonId]
  }

  function registerDriverJs(ref: DriverJsComponent) {
    driverJsRef = ref
  }

  function setTourOpen(open: boolean) {
    tourOpen.value = open
  }

  function triggerFirstTimeHelp(buttonId: DemoButtonId): boolean {
    if (!guidance.value) return false
    if (isVisited(buttonId)) return false
    markAsVisited(buttonId)
    driverJsRef?.triggerFirstTimeHelp(buttonId)
    return true
  }

  // --- User activity detection ---

  let resetTimer: null | ReturnType<typeof setTimeout> = null
  let trackUserInteractionInterval: null | ReturnType<typeof setInterval> = null
  // Sticky user activation (navigator.userActivation.hasBeenActive) is not reset by location.reload()
  // in Chromium/Electron — it is tied to the Window and never clears. Track interaction since this
  // page load ourselves so the reset timer only starts after a real user gesture post-reload.
  let userInteractedThisLoad = false

  const USER_IDLE_THRESHOLD_MS = 5000
  let lastMouseMove = 0
  const onMouseMove = () => {
    lastMouseMove = Date.now()
  }
  function isUserActive(): boolean {
    return navigator.userActivation.isActive || Date.now() - lastMouseMove < USER_IDLE_THRESHOLD_MS
  }

  const resetInSeconds = ref<null | number>(null)
  const options = ref<SharedUseOptions>({ ...TRADE_SHOW_OPTIONS })
  /** Disable Prompt: the prompt box only takes the profile's sample prompts. */
  const promptLocked = computed(() => enabled.value && options.value.demoModePromptDisabled)
  /** Tour, first-click help, notification dots, the badge, forced defaults and preloaded images. */
  const guidance = computed(() => enabled.value && options.value.demoModeGuidance)
  const showSamplePrompts = computed(() => enabled.value && options.value.demoModeSamplePrompts)
  const kiosk = computed(() => enabled.value && options.value.demoModeKiosk)
  /** Setup wizard, DevTools, the blocked settings sections and product mode. */
  const lockSettings = computed(() => enabled.value && options.value.demoModeLockSettings)
  const allowAttachments = computed(() => !enabled.value || options.value.demoModeAllowAttachments)
  const ephemeral = computed(() => enabled.value && options.value.demoModeEphemeral)
  const passcode = ref('')
  const hasPasscode = computed(() => passcode.value.length > 0)
  const source = ref<DemoModeSettings['source']>('user')
  const sharedInstall = ref(false)
  const policyPresent = computed(() => source.value === 'policy')
  // On a Shared Install the Setup Wizard row edits the Demo Policy, so the user's own values do not show.
  const savedSetup = computed<DemoModeSetup>(() => {
    if (!sharedInstall.value)
      return {
        enabled: enabled.value,
        resetInSeconds: resetInSeconds.value,
        options: { ...options.value },
      }
    return policyPresent.value
      ? {
          enabled: true,
          resetInSeconds: resetInSeconds.value,
          options: { ...options.value },
        }
      : { enabled: false, resetInSeconds: null, options: { ...TRADE_SHOW_OPTIONS } }
  })
  const policyPasscodeUnhashed = computed(
    () => policyPresent.value && hasPasscode.value && !isHashedDemoPasscode(passcode.value),
  )
  const savedPasscodeKeepable = computed(() => {
    if (!hasPasscode.value) return false
    if (!sharedInstall.value) return true
    return policyPresent.value && !policyPasscodeUnhashed.value
  })

  function applyDemoSettingsPayload(res: DemoModeSettings) {
    enabled.value = res.isDemoModeEnabled
    profile.value = res.profile ?? null
    resetInSeconds.value = res.demoModeResetInSeconds
    options.value = pickSharedUseOptions(res)
    passcode.value = res.demoModePasscode ?? ''
    source.value = res.source
    sharedInstall.value = res.sharedInstall

    const dotButtons =
      (profile.value?.notificationDotButtons as DemoButtonId[]) ?? FALLBACK_NOTIFICATION_DOT_BUTTONS
    const enabledModes = profile.value?.enabledModes ?? FALLBACK_ENABLED_MODES
    visitedButtons.value = createInitialVisitedState(dotButtons, enabledModes)
  }

  async function refreshFromMainConfig() {
    const res = await window.electronAPI.getDemoModeSettings()
    applyDemoSettingsPayload(res)
  }

  window.electronAPI.getDemoModeSettings().then((res) => {
    applyDemoSettingsPayload(res)

    if (res.isDemoModeEnabled && res.demoModeResetInSeconds) {
      const markInteracted = (e: Event) => {
        if (e.isTrusted) userInteractedThisLoad = true
      }
      // Delay attaching listeners so load/focus spurious events don't start the reset timer
      const GRACE_MS = 1000
      window.setTimeout(() => {
        window.addEventListener('click', markInteracted, { capture: true, once: true })
        window.addEventListener('keydown', markInteracted, { capture: true, once: true })
        window.addEventListener('mousemove', onMouseMove)
      }, GRACE_MS)
      trackUserInteraction()
    }
  })

  const showDemoToggle = computed(() => hasPasscode.value)

  function stopActivityTracking() {
    if (trackUserInteractionInterval) {
      clearInterval(trackUserInteractionInterval)
      trackUserInteractionInterval = null
    }
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
    window.removeEventListener('mousemove', onMouseMove)
  }

  function resetDemo() {
    stopActivityTracking()
    sessionStorage.clear()
    location.reload()
  }

  const trackUserInteraction = () => {
    if (trackUserInteractionInterval) {
      clearInterval(trackUserInteractionInterval)
      trackUserInteractionInterval = null
    }
    trackUserInteractionInterval = setInterval(() => {
      if (!userInteractedThisLoad) return
      if (isUserActive()) {
        if (resetTimer) {
          clearTimeout(resetTimer)
          resetTimer = null
        }
      } else {
        if (!resetTimer && resetInSeconds.value && !showResetDialog.value) {
          resetTimer = setTimeout(() => {
            resetTimer = null
            showResetDialog.value = true
          }, resetInSeconds.value * 1000)
        }
      }
    }, 1000)
  }

  function cancelReset() {
    showResetDialog.value = false
  }

  async function applyExplicitDefaults() {
    if (!guidance.value || explicitDefaultsState.value !== 'idle') return

    explicitDefaultsState.value = 'applying'
    try {
      // Brief delay so dependent stores (presets, models) finish their own async initialisation
      // after the app reaches "running" state before we override their values.
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await applyDemoModeExplicitDefaults()
    } finally {
      explicitDefaultsState.value = 'applied'
    }
  }

  function verifyPasscode(input: string): Promise<boolean> {
    return verifyDemoPasscode(input, passcode.value)
  }

  async function callDemoModeRow<Ok extends IpcOk>(
    call: () => Promise<Ok | IpcFail>,
    code: string,
    userMessageKey: string,
  ): Promise<Ok | null> {
    const result = await call().catch((error: unknown): IpcFail => ({
      success: false,
      error: String(error),
    }))
    if (result.success) return result
    errors.report(
      createAppError({
        category: 'setup',
        code,
        userMessage: i18n.state[userMessageKey],
        technicalMessage: result.error,
        surface: 'toast',
      }),
    )
    return null
  }

  async function setEnabled(value: boolean) {
    const result = await callDemoModeRow(
      value ? window.electronAPI.demoMode.enter : window.electronAPI.demoMode.leave,
      value ? 'demo-mode/enter-failed' : 'demo-mode/leave-failed',
      value ? 'DEMO_MODE_ENTER_FAILED' : 'DEMO_MODE_LEAVE_FAILED',
    )
    if (!result) return
    enabled.value = value
    setTimeout(() => location.reload(), 1000)
  }

  /** Null when the save failed (already reported). */
  async function saveConfig(
    update: DemoConfigUpdate,
  ): Promise<{ enteredDemoMode: boolean } | null> {
    // The update can carry the setup draft's reactive preset list, which IPC cannot clone.
    const plain = JSON.parse(JSON.stringify(update)) as DemoConfigUpdate
    const result = await callDemoModeRow(
      () => window.electronAPI.demoMode.save(plain),
      'demo-mode/save-failed',
      'DEMO_MODE_SAVE_FAILED',
    )
    if (result && !result.enteredDemoMode) await refreshFromMainConfig()
    return result
  }

  function restartIntoDemoMode() {
    return window.electronAPI.demoMode.restart()
  }

  return {
    enabled,
    profile,
    samplePrompts,
    notificationDotButtonIds,
    showDemoToggle,
    showResetDialog,
    tourOpen,
    isVisited,
    registerDriverJs,
    setTourOpen,
    triggerFirstTimeHelp,
    applyExplicitDefaults,
    verifyPasscode,
    setEnabled,
    saveConfig,
    restartIntoDemoMode,
    hasPasscode,
    source,
    sharedInstall,
    policyPresent,
    savedSetup,
    policyPasscodeUnhashed,
    savedPasscodeKeepable,
    resetInSeconds,
    options,
    promptLocked,
    guidance,
    showSamplePrompts,
    kiosk,
    lockSettings,
    allowAttachments,
    ephemeral,
    cancelReset,
    resetDemo,
    refreshFromMainConfig,
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useDemoMode, import.meta.hot))
}
