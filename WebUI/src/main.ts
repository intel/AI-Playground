import { createApp } from 'vue'
import App from './App.vue'
import { createPinia } from 'pinia'
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'
import { preserveStateAcrossHmr } from './assets/js/piniaHmrStatePreservation'
import { useI18N } from './assets/js/store/i18n'
import { useErrors } from './assets/js/store/errors'
import { createAppError } from './assets/js/errors/appError'
import { usePromptStore } from './assets/js/store/promptArea'
import { useCloudMode } from './assets/js/store/cloudMode'
import { useConversations } from './assets/js/store/conversations'
import { useSessions } from './assets/js/store/sessions'
import { useSessionChat } from './assets/js/store/sessionChat'
import { useSessionSettings } from './assets/js/store/sessionSettings'
import { useSetupWizard } from './assets/js/store/setupWizard'
import { useSessionLifecycle } from './assets/js/store/sessionLifecycle'
import { useSessionDefaultInputs } from './assets/js/store/sessionDefaultInputs'
import { useAgentMode } from './assets/js/store/agentMode'
import { useAgentTasks } from './assets/js/store/agentTasks'
import { useAgentTrialRuns } from './assets/js/store/agentTrialRuns'
import { useImageGenerationPresets } from './assets/js/store/imageGenerationPresets'
import { useTheme } from './assets/js/store/theme'
import { usePromptBarStyle } from './assets/js/store/promptBarStyle'
import { useMessageHiding } from './assets/js/store/messageHiding'
import { useChatAware } from './assets/js/store/chatAware'
import { useMediaModes } from './assets/js/store/mediaModes'
import { useDeveloperSettings } from './assets/js/store/developerSettings'
import { useModelPreferences } from './assets/js/store/modelPreferences'
import { useTextToSpeech } from './assets/js/store/textToSpeech'
import { useQwen3TextToSpeech } from './assets/js/store/qwen3TextToSpeech'
import { useTextInference } from './assets/js/store/textInference'
import { usePresets } from './assets/js/store/presets'
import { useProductMode } from './assets/js/store/productMode'
import { useBackendServices } from './assets/js/store/backendServices'
import { initLaminarTelemetry } from './lib/laminarTelemetry'
import { initDebugSettings } from './assets/js/store/debugSettings'
import { startMediaRequestBridge } from './assets/js/artifact/mediaRequestBridge'
import { startChatAskBridge } from './assets/js/chat/chatAskBridge'
import { startCloseAskBridge } from './assets/js/lifecycle/closeAskBridge'
import { startPreferencesFlushBridge } from '@/lib/fileBackedPreferences'
import { startPermissionsAdapter } from './assets/js/permissions/permissionsAdapter'
import { startModelDownloader } from './lib/modelDownloaderWiring'
import { usePermissionGrants } from './assets/js/store/permissionGrants'
import { useComponentHolds } from './assets/js/store/componentHolds'
import { startQueueActivityProjection } from './lib/queueActivityProjection'
import { startNotificationConfigPush } from './lib/notificationConfigPush'
import { startKernelLedgerProjection } from './lib/kernelLedgerProjection'
import {
  LEGACY_HOME_AGENT_STORAGE_KEY,
  migrateHomeAgentThreads,
} from './lib/homeAgentThreadMigration'
import { demoAwareStorage } from './assets/js/demoAwareStorage'
import { isEphemeralSession, pickSharedUseOptions } from './lib/sharedUsePolicy'

const [settings, initialPage] = await Promise.all([
  window.electronAPI.getDemoModeSettings(),
  window.electronAPI.getInitialPage(),
  // Before the first inference: AI SDK 7 takes its telemetry integration once,
  // and a call made earlier would go untraced.
  initLaminarTelemetry(),
  // Before the first preset list is built: it decides whether the dev-only test
  // model and dummy workflows are in it.
  initDebugSettings(),
])
window.__AIPG_DEMO_MODE__ = isEphemeralSession(settings)
window.__AIPG_SHARED_USE__ = settings.isDemoModeEnabled ? pickSharedUseOptions(settings) : null

const app = createApp(App)
const pinia = createPinia()
pinia.use(piniaPluginPersistedstate)
pinia.use(preserveStateAcrossHmr)
app.use(pinia)

// Global capture: route Vue render/lifecycle errors and uncaught async rejections
// into the central error sink so nothing fails silently. Deliberate per-path
// reporting still drives the primary UX; this is the safety net.
const errors = useErrors()
app.config.errorHandler = (err, _instance, info) => {
  errors.report(err, {
    code: 'vue/component-error',
    severity: 'error',
    technicalMessage: `Vue error in ${info}`,
  })
}
window.addEventListener('unhandledrejection', (event) => {
  errors.report(event.reason, { code: 'global/unhandled-rejection', severity: 'error' })
})
// Chromium's notice that resize notifications were deferred a frame; nothing failed.
const RESIZE_OBSERVER_NOTICE =
  /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/
window.addEventListener('error', (event) => {
  if (RESIZE_OBSERVER_NOTICE.test(event.message)) return
  errors.report(event.error ?? event.message, {
    code: 'global/uncaught-error',
    severity: 'error',
  })
})

if (initialPage !== null) {
  usePromptStore().setCurrentMode(initialPage)
} else {
  // No configured landing page: open on whichever mode the persisted active
  // preset belongs to (the preset persists across restarts, the mode doesn't).
  usePromptStore().alignModeToActivePreset()
}

// The main-process artifact runner asks the renderer for model checks
// over this bridge. Download consent goes through the permissions adapter.
startMediaRequestBridge()
// Chat tools run in main and ask this side by name for the few things that are
// genuinely the window's: the speech engine (and its download prompt),
// Chromium's audio decoder, and a Channel's spoken reply.
startChatAskBridge()
startCloseAskBridge()
startPreferencesFlushBridge()
startModelDownloader()
startPermissionsAdapter()

// Hydrate the conversation threads from the kernel's files (step 8) before
// anything mounts, so the history panel and a resumed chat turn never see a
// half-hydrated map. This is also where the one-shot localStorage migration
// runs on a legacy boot.
await useConversations().init()

// Before anything judges a Session's or an agent's backend: Cloud Mode decides whether `cloud`
// is available, and its section lives in the kernel's preferences file.
await useCloudMode().init()

// The Sessions panel lists what is on disk from first paint, with a Session open.
const sessions = useSessions()
const sessionsListed = await sessions.hydrate()
// Non-agent chat presets write into the open Session's chat transcript.
useSessionChat()

// Before Agent Mode resumes turns, so a Trial Run's Step ending meanwhile is not missed.
const agentTrialRuns = useAgentTrialRuns()
// Same for agent-session records (step 8): the Sessions panel and a resumed
// agent turn read a fully hydrated map. Instantiating the store here is safe —
// its setup only wires IPC and chat transport, no backend work.
const agentMode = useAgentMode()
await agentMode.init()
await useAgentTasks().init()
await agentTrialRuns.init()

// Same for the generated-media gallery (step 8): the history strip hydrates
// from the record files under media/records/, and the one-shot localStorage
// upload runs on a legacy boot.
await useImageGenerationPresets().init()

// Chat presets' tool defaults depend on the product mode, so know it before their settings load.
await useProductMode().hydrateFromMain()

// User preferences moved out of localStorage (step 8, §6.1): theme, dev
// toggles, model favorites and the TTS voice stores hydrate from the
// kernel's preferences.json — in parallel, since each section is
// independent — before anything mounts, so the theme applies on first paint
// and no consumer sees a pre-hydration default. The per-preset settings
// (textInference, presets variant picks) ride the same file; they init
// alongside their stores' rename migrations, after the imageGeneration
// store's own init has consumed its half of the shared legacy key. The
// backendServices launch flags hydrate from settings.json the same way, so
// any service start already sees the machine's flags.
await Promise.all([
  useTheme().init(),
  usePromptBarStyle().init(),
  useMessageHiding().init(),
  useChatAware().init(),
  useMediaModes().init(),
  useDeveloperSettings().init(),
  useModelPreferences().init(),
  useTextToSpeech().init(),
  useQwen3TextToSpeech().init(),
  useTextInference().init(),
  usePresets().init(),
  useBackendServices().init(),
  usePermissionGrants().init(),
])

// Needs both the agent store's persisted defaults and the hydrated Default Settings.
agentMode.adoptDefaultCapabilities()
const assistantDefaultCapabilities = () => agentMode.agentDefaults().capabilities
// Only now, so a first-boot Session takes the user's Assistant defaults, not the built-in ones.
sessions.provideDefaultCapabilities(assistantDefaultCapabilities)
if (sessionsListed) await sessions.ensureOpenSession()

// Once Default Settings and the Channel pointers have hydrated: a migrated Session takes the
// defaults, and the pointers' live copy takes the Channel Session main set.
await migrateHomeAgentThreads({
  storedHomeAgentState: () => demoAwareStorage.getItem(LEGACY_HOME_AGENT_STORAGE_KEY),
  defaultCapabilities: assistantDefaultCapabilities,
  migrate: (input) => window.electronAPI.sessions.migrateHomeAgentThreads(input),
  setChannelSession: (kind, sessionRef) =>
    void window.electronAPI.channelHost.setChannelSession(kind, sessionRef),
  report: (error) => errors.report(error),
})

// Binds every other preset's settings to the open Session once the Default Settings
// they copy from have hydrated (ADR-0004).
await useSessionSettings().whenLoaded()
// The default-GPU override rewrites the stored picks of every Session main-side;
// this refreshes the open Session's in-memory copies. Wired here because the
// sessionSettings store cannot import the wizard store (presetSwitching closes
// that cycle), so the composition root hands the callback across.
const sessionSettingsStore = useSessionSettings()
useSetupWizard().afterDeviceRewrite = () => sessionSettingsStore.reloadFromDisk()
// Hydrate opened a Session without going through openSession.
useAgentMode().reloadOpenSessionSettings()
await useSessionLifecycle().restoreOpenSessionPreset()
// Edit, Video and Speech-to-Text presets start with the Session's newest matching artifact.
useSessionDefaultInputs()

// Relabel a parked chat tool's activity with its queue position (the
// orchestrator's queue events, step 7). Ledger events (activity / error /
// stored) project onto the renderer sinks (step 14).
startQueueActivityProjection()
startKernelLedgerProjection()
startNotificationConfigPush()

// The in-use guard's window half: report speech/download holds to main and project
// its own back, so the Component Manager can disable a row the moment work starts.
useComponentHolds()

const i18n = useI18N()
i18n.init().then(() => {
  const languages = i18n.state
  app.config.globalProperties.languages = languages
  app.provide('languages', languages)
  app.mount('#app')
  void window.electronAPI.takeCrashRecoveryNotice().then((reason) => {
    if (!reason) return
    errors.report(
      createAppError({
        category: 'unknown',
        code: 'app/window-crash-recovered',
        severity: 'warning',
        surface: 'toast',
        userMessage: languages.WINDOW_CRASH_RECOVERED.replace('{reason}', reason),
        technicalMessage: `The app window was reloaded after its page crashed (${reason}).`,
      }),
    )
  })
})
