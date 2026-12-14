import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import pkg from '../package.json'
import type { LocalSettings } from './kernel/localSettings.ts'
import { ModelPaths } from '@/assets/js/store/models'
import { cloneForIpc } from '@/lib/cloneForIpc'
import type { ChannelKind } from '@/assets/js/store/channels/types'
import type { DocumentEmbedding, EmbedInquiry, IndexedDocument } from '@/types/rag'
import type { PhisonKmIngestConfig, WarmupRequest } from '@/types/phisonKmRag'
import type {
  AgentModeTurnConfig,
  AgentToolExecuteRequest,
  AgentToolSpec,
  AttachmentTarget,
  DeleteAgentTurnsRequest,
  HermesIdleTargetRequest,
  SessionFileAction,
} from '@/types/agentIpc'
import type { AgentMediaFileAction, AgentMediaFileRef } from '@/types/agentMediaDetails'
import type { AgentSessionRecordWire, MountedFolderAccess } from '@/types/agentSessionIpc'
import type {
  ArtifactMediaType,
  AssistantCapabilityDefaults,
  AudioTurnRequest,
  HarnessGameWorkspace,
  Summariser,
  SessionCreateOptions,
  SessionTurn,
  ShowMoreSection,
} from '@/types/sessionIpc'
import type { AgentDraft, AgentTask, TrialRunRecord } from '@/types/agentTaskIpc'
import type { PresetSessionSettings, SelectedPreset } from '@/types/sessionSettings'
import type { ArtifactRunRequest } from '@/types/artifactIpc'
import type { ChatTurnRequest, DeviceChoice } from '@/types/chatIpc'
import type { PreferencesFlushPayload } from '@/types/preferencesIpc'
import type { ChatAnswerPayload, ChatAskPayload } from '@/types/chatRequests'
import type { ComfyUICustomNodeRepoId } from '@/types/comfyuiIpc'
import type { ComputeSnapshot } from '@/types/computeMetrics'
import type { ConversationSaveRequest } from '@/types/conversationIpc'
import type { DemoConfigUpdate } from '@/types/demoModeIpc'
import type { McpServerConfig } from '@/types/mcpIpc'
import type { PauseReason } from '@/types/kernelEvents'
import type { CloseAnswerPayload, CloseAskPayload, InFlightWorkItem } from '@/types/lifecycleIpc'
import type { HeldComponent } from '@/types/componentChange'
import type { MediaRequestPayload, MediaResponsePayload } from '@/types/mediaRequests'
import type { SpeechSynthesisRequest } from '@/types/speechIpc'
import type { RemoteKernelConfigUpdate, RemoteKernelPairRequest } from '@/types/remoteKernelIpc'
import type {
  ChannelPortAnswer,
  ChannelPortAsk,
  ChannelPortState,
  ChannelsLegacyState,
} from '@/types/channelHostIpc'
import type { NotificationConfig } from '@/types/notificationsIpc'
import type {
  PermissionGrant,
  PermissionGrantOrigin,
  PermissionsPromptPayload,
  PermissionsPromptResponse,
} from '@/types/permissionsIpc'
import type {
  ChannelArgs,
  ChannelResult,
  ElectronApi,
  InvokeChannelName,
  MessageBoxOptions,
  OpenDialogOptions,
  PushChannelName,
  PushPayload,
  RawPushChannelName,
  SaveDialogOptions,
  SendChannelName,
} from '@/types/ipcChannels'

function listen<T>(channel: string, callback: (data: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, data: T) => callback(data)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

function invoke<N extends InvokeChannelName>(
  channel: N,
  ...args: ChannelArgs<N>
): Promise<ChannelResult<N>> {
  return ipcRenderer.invoke(channel, ...args) as unknown as Promise<ChannelResult<N>>
}

function send<N extends SendChannelName>(channel: N, ...args: ChannelArgs<N>): void {
  ipcRenderer.send(channel, ...args)
}

function onPush<N extends PushChannelName>(
  channel: N,
  cb: (data: PushPayload<N>) => void,
): () => void {
  return listen(channel, cb)
}

// Raw pushes keep the legacy member shape: the callback is registered with
// `ipcRenderer.on` and no unsubscribe is returned.
function onRaw<N extends RawPushChannelName>(channel: N, cb: (data: PushPayload<N>) => void): void {
  listen(channel, cb)
}

contextBridge.exposeInMainWorld('envVars', {
  platformTitle: import.meta.env.VITE_PLATFORM_TITLE,
  debugToolsEnabled: import.meta.env.VITE_DEBUG_TOOLS === 'true',
  productVersion: pkg.version,
  // Which build this is, baked in by vite.config.mts. Empty when the source has
  // no git history (an exported tree), so the UI must treat them as optional.
  gitCommit: import.meta.env.VITE_GIT_COMMIT ?? '',
  gitTag: import.meta.env.VITE_GIT_TAG ?? '',
})
contextBridge.exposeInMainWorld('electronAPI', {
  startDrag: (fileName: string) => send('ondragstart', fileName),
  getFilePath: (file: File) => webUtils.getPathForFile(file),
  getServices: () => invoke('getServices'),
  getBackendAuthToken: (serviceName: string) => invoke('getBackendAuthToken', serviceName),
  updateServiceSettings: (settings: ServiceSettings) => invoke('updateServiceSettings', settings),
  uninstall: (serviceName: string) => invoke('uninstall', serviceName),
  selectDevice: (serviceName: string, deviceId: string) =>
    invoke('selectDevice', serviceName, deviceId),
  selectSttDevice: (serviceName: string, deviceId: string) =>
    invoke('selectSttDevice', serviceName, deviceId),
  detectDevices: (serviceName: string) => invoke('detectDevices', serviceName),
  startService: (serviceName: string) => invoke('startService', serviceName),
  stopService: (serviceName: string) => invoke('stopService', serviceName),
  setUpService: (serviceName: BackendServiceName) => invoke('setUpService', serviceName),
  componentChangeAdmission: (serviceName: BackendServiceName) =>
    invoke('componentChangeAdmission', serviceName),
  updatePresetsFromIntelRepo: () => invoke('updatePresetsFromIntelRepo'),
  reloadPresets: () => invoke('reloadPresets'),
  getUserPresetsPath: () => invoke('getUserPresetsPath'),
  loadUserPresets: () => invoke('loadUserPresets'),
  saveUserPreset: (presetContent: string) => invoke('saveUserPreset', presetContent),
  deleteUserPreset: (name: string) => invoke('deleteUserPreset', name),
  resolveBackendVersion: (serviceName: BackendServiceName) =>
    invoke('resolveBackendVersion', serviceName),
  getInstalledBackendVersion: (serviceName: BackendServiceName) =>
    invoke('getInstalledBackendVersion', serviceName),
  getGitHubRepoUrl: () => invoke('getGitHubRepoUrl'),
  openDevTools: () => send('openDevTools'),
  setVerboseAgentLogging: (enabled: boolean) => send('setVerboseAgentLogging', enabled),
  openUrl: (url: string) => send('openUrl', url),
  getLocaleSettings: () => invoke('getLocaleSettings'),
  updateLocalSettings: (updates: Partial<LocalSettings>) => invoke('updateLocalSettings', updates),
  getLocalSettings: () => invoke('getLocalSettings'),
  detectHardwareForModeRecommendation: () => invoke('detectHardwareForModeRecommendation'),
  getWinSize: () => invoke('getWinSize'),
  setWinSize: (width: number, height: number) => invoke('setWinSize', width, height),
  showSaveDialog: (options: SaveDialogOptions) => invoke('showSaveDialog', options),
  saveMediaCopy: (url: string) => invoke('saveMediaCopy', url),
  showMessageBox: (options: MessageBoxOptions) => invoke('showMessageBox', options),
  miniWindow: () => send('miniWindow'),
  getInitialPage: () => invoke('getInitialPage'),
  takeCrashRecoveryNotice: () => invoke('takeCrashRecoveryNotice'),
  getDemoModeSettings: () => invoke('getDemoModeSettings'),
  showOpenDialog: (options: OpenDialogOptions) => invoke('showOpenDialog', options),
  saveImage: (url: string) => send('saveImage', url),
  saveImageToMediaInput: (dataUri: string) => invoke('saveImageToMediaInput', dataUri),
  saveAudioToMediaInput: (dataUri: string) => invoke('saveAudioToMediaInput', dataUri),
  saveGeneratedAudio: (audioBase64: string, filename: string, options?: { overwrite?: boolean }) =>
    invoke('saveGeneratedAudio', audioBase64, filename, options),
  readLocalAudioAsDataUri: (filePath: string) => invoke('readLocalAudioAsDataUri', filePath),
  deleteGeneratedAudio: (filePath: string) => invoke('deleteGeneratedAudio', filePath),
  readAipgMediaAsBase64: (url: string) => invoke('readAipgMediaAsBase64', url),
  openImageWin: (url: string, title: string, width: number, height: number) =>
    send('openImageWin', url, title, width, height),
  screenChange: (callback: (metrics: { width: number; height: number }) => void) =>
    onRaw('display-metrics-changed', callback),
  existsPath: (path: string) => invoke('existsPath', path),
  isFolderPath: (path: string) => invoke('isFolderPath', path),
  addDocumentToRAGList: (doc: IndexedDocument, phisonKmConfig?: PhisonKmIngestConfig) =>
    invoke('addDocumentToRAGList', doc, phisonKmConfig),
  embedInputUsingRag: (embedInquiry: EmbedInquiry) => invoke('embedInputUsingRag', embedInquiry),
  warmupKVCacheForDocument: (request: WarmupRequest) => invoke('warmupKVCacheForDocument', request),
  cancelKmWarmup: () => invoke('cancelKmWarmup'),
  getEmbeddingServerUrl: (serviceName: string) => invoke('getEmbeddingServerUrl', serviceName),
  ensureEmbeddingServerReady: (serviceName: string, embeddingModelName: string) =>
    invoke('ensureEmbeddingServerReady', serviceName, embeddingModelName),
  getInitSetting: () => invoke('getInitSetting'),
  updateModelPaths: (modelPaths: ModelPaths) => invoke('updateModelPaths', modelPaths),
  restorePathsSettings: () => invoke('restorePathsSettings'),
  loadModels: () => invoke('loadModels'),
  getLaminarConfig: () => invoke('getLaminarConfig'),
  getComputeMetrics: () => invoke('getComputeMetrics'),
  getComputeMetricsDiagnostics: () => invoke('getComputeMetricsDiagnostics'),
  onComputeMetricsUpdate: (callback: (snapshot: ComputeSnapshot) => void) =>
    onRaw('computeMetricsUpdate', callback),
  laminarTelemetryEvent: (name: string, payload: string) =>
    send('laminarTelemetryEvent', name, payload),
  zoomIn: () => invoke('zoomIn'),
  zoomOut: () => invoke('zoomOut'),
  getDownloadedGGUFLLMs: () => invoke('getDownloadedGGUFLLMs'),
  getDownloadedOpenVINOLLMModels: () => invoke('getDownloadedOpenVINOLLMModels'),
  getDownloadedEmbeddingModels: () => invoke('getDownloadedEmbeddingModels'),
  getComfyUIModels: (modelType: string) => invoke('getComfyUIModels', modelType),
  scanModelLibrary: () => invoke('scanModelLibrary'),
  getLlamaCppVramInputs: (modelName: string, mmprojName?: string) =>
    invoke('getLlamaCppVramInputs', modelName, mmprojName),
  showModelInFolder: (modelPath: string) => invoke('showModelInFolder', modelPath),
  deleteModelPath: (modelPath: string) => invoke('deleteModelPath', modelPath),
  getPlatform: () => invoke('getPlatform'),
  getHomePath: () => invoke('getHomePath'),
  demoMode: {
    leave: () => invoke('demoMode:leave'),
    enter: () => invoke('demoMode:enter'),
    save: (update: DemoConfigUpdate) => invoke('demoMode:save', update),
    restart: () => invoke('demoMode:restart'),
    listPresets: () => invoke('demoMode:listPresets'),
  },
  safeStorage: {
    isEncryptionAvailable: () => invoke('safeStorage:isEncryptionAvailable'),
    enablePlainTextEncryption: () => invoke('safeStorage:enablePlainTextEncryption'),
  },
  openImageWithSystem: (url: string) => send('openImageWithSystem', url),
  openImageInFolder: (url: string) => send('openImageInFolder', url),
  setFullScreen: (enable: boolean) => send('setFullScreen', enable),
  onDebugLog: (
    callback: (data: { level: 'error' | 'warn' | 'info'; source: string; message: string }) => void,
  ) => onRaw('debugLog', callback),
  getComfyUiDefaultParameters: () => invoke('getComfyUiDefaultParameters'),
  getLlamaCppDefaultParameters: () => invoke('getLlamaCppDefaultParameters'),
  detectPhisonSsd: () => invoke('detectPhisonSsd'),
  detectOem: () => invoke('detectOem'),
  cameraCapture: {
    isDirectRunning: () => invoke('cameraCapture:isDirectRunning'),
    registerShortcut: () => invoke('cameraCapture:registerShortcut'),
    unregisterShortcut: () => invoke('cameraCapture:unregisterShortcut'),
    onShortcut: (callback: (payload: null) => void) => onPush('cameraCapture:shortcut', callback),
  },
  onServiceSetUpProgress: (callback: (data: SetupProgress) => void) =>
    onRaw('serviceSetUpProgress', callback),
  onKernelEvent: (callback: (event: import('../src/types/kernelEvents').KernelEvent) => void) =>
    listen('kernel:event', callback),
  getKernelSnapshot: () => invoke('kernel:getSnapshot'),
  reportInFlightWork: (work: InFlightWorkItem[]) => send('lifecycle:reportWork', work),
  reportComponentHolds: (holds: HeldComponent[]) => send('lifecycle:reportComponentHolds', holds),
  requestAppClose: () => send('lifecycle:requestClose'),
  lifecycle: {
    onAskClose: (callback: (payload: CloseAskPayload) => void) =>
      onPush('lifecycle:askClose', callback),
    onCloseQuestionChanged: (callback: (payload: CloseAskPayload) => void) =>
      onPush('lifecycle:closeQuestionChanged', callback),
    onHoldSchedules: (callback: (held: boolean) => void) =>
      onPush('lifecycle:holdSchedules', callback),
    answerClose: (payload: CloseAnswerPayload) => send('lifecycle:answerClose', payload),
    bridgeReady: () => send('lifecycle:bridgeReady'),
    restart: () => invoke('lifecycle:restart'),
    openSettingsFile: () => invoke('lifecycle:openSettingsFile'),
  },
  onShowToast: (callback: (data: { type: string; message: string }) => void) =>
    onRaw('show-toast', callback),
  ensureBackendReadiness: (
    serviceName: string,
    llmModelName: string,
    embeddingModelName?: string,
    contextSize?: number,
    modelArgs?: string,
    skipGpuAdmission?: boolean,
    options?: { remember?: boolean; device?: import('../src/types/chatIpc').DeviceChoice },
  ) =>
    invoke(
      'ensureBackendReadiness',
      serviceName,
      llmModelName,
      embeddingModelName,
      contextSize,
      modelArgs,
      skipGpuAdmission,
      options,
    ),
  setLastChatBackendLoadActive: (active: boolean) => invoke('setLastChatBackendLoadActive', active),
  rememberChatBackendLoad: (
    args: NonNullable<import('../src/types/chatIpc').ChatModelConfig['readiness']>,
  ) => invoke('rememberChatBackendLoad', args),
  artifact: {
    run: (request: ArtifactRunRequest, options?: { queue?: 'turn' | 'queue' }) =>
      invoke('artifact:run', cloneForIpc(request), options),
    cancel: (runId?: string) => invoke('artifact:cancel', runId),
    respond: (payload: MediaResponsePayload) => invoke('artifact:respond', payload),
    onRequest: (callback: (payload: MediaRequestPayload) => void) =>
      onPush('artifact:request', callback),
  },
  permissions: {
    requestDownload: (models: unknown[], options?: { conversationKey?: string }) =>
      invoke('permissions:requestDownload', cloneForIpc(models), options),
    requestVramWarning: (req: { presetName: string; message: string }) =>
      invoke('permissions:requestVramWarning', req),
    list: () => invoke('permissions:list'),
    grant: (key: string, origin: PermissionGrantOrigin) => invoke('permissions:grant', key, origin),
    revoke: (key: string) => invoke('permissions:revoke', key),
    restore: (previous: PermissionGrant) => invoke('permissions:restore', cloneForIpc(previous)),
    migrate: (incoming: Record<string, PermissionGrant>) =>
      invoke('permissions:migrate', cloneForIpc(incoming)),
    respond: (payload: PermissionsPromptResponse) => invoke('permissions:respond', payload),
    awaitingUser: (conversationKey: string, waiting: boolean, reason?: PauseReason) =>
      send('permissions:awaitingUser', conversationKey, waiting, reason),
    onPrompt: (callback: (payload: PermissionsPromptPayload) => void) =>
      onPush('permissions:prompt', callback),
  },
  notifications: {
    setConfig: (config: NotificationConfig) => send('notifications:setConfig', config),
    lookupMessage: (kind: ChannelKind, ref: string) =>
      invoke('notifications:lookupMessage', kind, ref),
    recordStartPromptRequest: (kind: ChannelKind, ref: string) =>
      invoke('notifications:recordStartPromptRequest', kind, ref),
  },
  chat: {
    submitTurn: (request: ChatTurnRequest) => invoke('chat:submitTurn', cloneForIpc(request)),
    resumeTurn: (conversationKey: string) => invoke('chat:resumeTurn', conversationKey),
    cancelTurn: (conversationKey: string, turnId: string) =>
      invoke('chat:cancelTurn', conversationKey, turnId),
    answer: (payload: ChatAnswerPayload) => invoke('chat:answer', cloneForIpc(payload)),
    onAsk: (callback: (payload: ChatAskPayload) => void) => onPush('chat:ask', callback),
  },
  sessions: {
    list: () => invoke('sessions:list'),
    create: (groupId?: string, options?: SessionCreateOptions) =>
      invoke('sessions:create', groupId, options && cloneForIpc(options)),
    open: (id: string) => invoke('sessions:open', id),
    missingArtifacts: (id: string) => invoke('sessions:missingArtifacts', id),
    rename: (id: string, title: string) => invoke('sessions:rename', id, title),
    setReachable: (id: string, reachable: boolean, options?: AssistantCapabilityDefaults) =>
      invoke('sessions:setReachable', id, reachable, options && cloneForIpc(options)),
    setRealShellFolders: (folders: string[]) =>
      invoke('sessions:setRealShellFolders', cloneForIpc(folders)),
    migrateHomeAgentThreads: (input: { routingKey: string | null } & AssistantCapabilityDefaults) =>
      invoke('sessions:migrateHomeAgentThreads', cloneForIpc(input)),
    pin: (id: string, pinned: boolean) => invoke('sessions:pin', id, pinned),
    setIncludedInOverviews: (id: string, included: boolean, request?: Summariser) =>
      request === undefined
        ? invoke('sessions:setIncludedInOverviews', id, included)
        : invoke('sessions:setIncludedInOverviews', id, included, cloneForIpc(request)),
    refreshOverviewSummary: (id: string, request: Summariser) =>
      invoke('sessions:refreshOverviewSummary', id, cloneForIpc(request)),
    retryOverviewUpdate: (id: string, entryId: string, request: Summariser) =>
      invoke('sessions:retryOverviewUpdate', id, entryId, cloneForIpc(request)),
    resumePendingOverviewUpdates: (request: Summariser) =>
      invoke('sessions:resumePendingOverviewUpdates', cloneForIpc(request)),
    overviewUpdates: (id: string) => invoke('sessions:overviewUpdates', id),
    addFolder: (id: string, hostPath: string) => invoke('sessions:addFolder', id, hostPath),
    removeFolder: (id: string, folderId: string) => invoke('sessions:removeFolder', id, folderId),
    setFolderAccess: (id: string, folderId: string, access: MountedFolderAccess) =>
      invoke('sessions:setFolderAccess', id, folderId, access),
    starFolder: (id: string, folderId: string) => invoke('sessions:starFolder', id, folderId),
    openFolder: (id: string, folderId?: string) => invoke('sessions:openFolder', id, folderId),
    missingWorkspace: (id: string) => invoke('sessions:missingWorkspace', id),
    locateWorkspace: (id: string, hostPath: string) =>
      invoke('sessions:locateWorkspace', id, hostPath),
    startNewWorkspace: (id: string) => invoke('sessions:startNewWorkspace', id),
    pickAgent: (id: string, agentId: string | null) => invoke('sessions:pickAgent', id, agentId),
    createGroup: (id: string, name: string) => invoke('sessions:createGroup', id, name),
    moveToGroup: (id: string, groupId: string | null) =>
      invoke('sessions:moveToGroup', id, groupId),
    renameGroup: (groupId: string, name: string) => invoke('sessions:renameGroup', groupId, name),
    deleteGroup: (groupId: string) => invoke('sessions:deleteGroup', groupId),
    setGroupExpanded: (groupId: string, expanded: boolean) =>
      invoke('sessions:setGroupExpanded', groupId, expanded),
    setShowMore: (section: ShowMoreSection, shown: boolean) =>
      invoke('sessions:setShowMore', section, shown),
    delete: (id: string) => invoke('sessions:delete', id),
    deletePreview: (id: string) => invoke('sessions:deletePreview', id),
    saveBugReport: (id: string) => invoke('sessions:saveBugReport', id),
    revealBugReport: (filePath: string) => invoke('sessions:revealBugReport', filePath),
    harnessSession: (id: string, presetName: string, game?: HarnessGameWorkspace) =>
      invoke('sessions:harnessSession', id, presetName, game),
    taskRunHarness: (id: string) => invoke('sessions:taskRunHarness', id),
    saveTimelineMessages: (id: string, messages: unknown[]) =>
      invoke('sessions:saveTimelineMessages', id, cloneForIpc(messages)),
    removeTimelineMessages: (id: string, messageIds: string[]) =>
      invoke('sessions:removeTimelineMessages', id, messageIds),
    addHiddenMessages: (id: string, messageIds: string[]) =>
      invoke('sessions:addHiddenMessages', id, messageIds),
    clearHiddenMessages: (id: string) => invoke('sessions:clearHiddenMessages', id),
    clearAllHiddenMessages: () => invoke('sessions:clearAllHiddenMessages'),
    saveChatTranscript: (id: string, messages: unknown[]) =>
      invoke('sessions:saveChatTranscript', id, cloneForIpc(messages)),
    recordAudioTurn: (turn: AudioTurnRequest) =>
      invoke('sessions:recordAudioTurn', cloneForIpc(turn)),
    listArtifacts: () => invoke('sessions:listArtifacts'),
    listCreatedFiles: () => invoke('sessions:listCreatedFiles'),
    deleteArtifact: (sessionId: string, url: string) =>
      invoke('sessions:deleteArtifact', sessionId, url),
    openArtifact: (sessionId: string, url: string) =>
      invoke('sessions:openArtifact', sessionId, url),
    readSettings: (id: string) => invoke('sessions:readSettings', id),
    writePresetSettings: (id: string, presetName: string, entry: PresetSessionSettings) =>
      invoke('sessions:writePresetSettings', id, presetName, cloneForIpc(entry)),
    writeSelectedPreset: (id: string, selection: SelectedPreset | null) =>
      invoke(
        'sessions:writeSelectedPreset',
        id,
        selection === null ? null : cloneForIpc(selection),
      ),
    rewriteDevicePicks: (picks: Record<string, DeviceChoice>) =>
      invoke('sessions:rewriteDevicePicks', cloneForIpc(picks)),
    beginTurn: (id: string, turn: SessionTurn) =>
      invoke('sessions:beginTurn', id, cloneForIpc(turn)),
    endTurn: (id: string, turnId: string) => invoke('sessions:endTurn', id, turnId),
    newestArtifact: (id: string, mediaType: ArtifactMediaType) =>
      invoke('sessions:newestArtifact', id, mediaType),
  },
  conversations: {
    bootstrap: () => invoke('conversations:bootstrap'),
    migrate: (payload: unknown) => invoke('conversations:migrate', cloneForIpc(payload)),
    save: (request: ConversationSaveRequest) => invoke('conversations:save', cloneForIpc(request)),
    delete: (id: string) => invoke('conversations:delete', id),
    saveLastMainKey: (key: string | null) => invoke('conversations:saveLastMainKey', key),
  },
  mediaItems: {
    bootstrap: () => invoke('mediaItems:bootstrap'),
    migrate: (items: unknown[]) => invoke('mediaItems:migrate', cloneForIpc(items)),
    save: (items: unknown[]) => invoke('mediaItems:save', cloneForIpc(items)),
    delete: (ids: string[]) => invoke('mediaItems:delete', ids),
  },
  preferences: {
    read: () => invoke('preferences:read'),
    migrate: (section: string, payload: unknown) =>
      invoke('preferences:migrate', section, cloneForIpc(payload)),
    write: (section: string, value: unknown) =>
      invoke('preferences:write', section, cloneForIpc(value)),
    onFlushAsk: (callback: (payload: PreferencesFlushPayload) => void) =>
      onPush('preferences:flushAsk', callback),
    flushDone: (payload: PreferencesFlushPayload) => send('preferences:flushDone', payload),
  },
  ragDocuments: {
    read: () => invoke('ragDocuments:read'),
    migrate: (payload: unknown) => invoke('ragDocuments:migrate', cloneForIpc(payload)),
    write: (value: unknown) => invoke('ragDocuments:write', cloneForIpc(value)),
    upload: (name: string, bytes: Uint8Array) => invoke('ragDocuments:upload', name, bytes),
  },
  getBackendLaunchSettings: () => invoke('getBackendLaunchSettings'),
  migrateBackendLaunchSettings: (payload: unknown) =>
    invoke('migrateBackendLaunchSettings', cloneForIpc(payload)),
  startTranscriptionServer: (modelName: string) => invoke('startTranscriptionServer', modelName),
  applySessionDevice: (key: string, device?: import('../src/types/chatIpc').DeviceChoice) =>
    invoke('applySessionDevice', key, device),
  stopTranscriptionServer: () => invoke('stopTranscriptionServer'),
  getTranscriptionServerUrl: () => invoke('getTranscriptionServerUrl'),
  startSpeechServer: (modelName: string) => invoke('startSpeechServer', modelName),
  stopSpeechServer: () => invoke('stopSpeechServer'),
  getSpeechServerUrl: () => invoke('getSpeechServerUrl'),
  synthesizeSpeech: (options: SpeechSynthesisRequest) => invoke('synthesizeSpeech', options),
  ensureOvmsImageReady: (
    serviceName: string,
    modelName: string,
    keepModelsLoaded?: boolean,
    resolution?: string,
  ) => invoke('ensureOvmsImageReady', serviceName, modelName, keepModelsLoaded, resolution),
  stopOvmsChatServers: () => invoke('stopOvmsChatServers'),
  getOvmsImageServerUrl: () => invoke('getOvmsImageServerUrl'),
  // ComfyUI Tools
  comfyui: {
    isGitInstalled: () => invoke('comfyui:isGitInstalled'),
    isComfyUIInstalled: () => invoke('comfyui:isComfyUIInstalled'),
    getGitRef: (repoDir: string) => invoke('comfyui:getGitRef', repoDir),
    isPackageInstalled: (packageSpecifier: string) =>
      invoke('comfyui:isPackageInstalled', packageSpecifier),
    installPypiPackage: (packageSpecifier: string) =>
      invoke('comfyui:installPypiPackage', packageSpecifier),
    isCustomNodeInstalled: (nodeRepoRef: ComfyUICustomNodeRepoId) =>
      invoke('comfyui:isCustomNodeInstalled', nodeRepoRef),
    downloadCustomNode: (nodeRepoData: ComfyUICustomNodeRepoId) =>
      invoke('comfyui:downloadCustomNode', nodeRepoData),
    uninstallCustomNode: (nodeRepoData: ComfyUICustomNodeRepoId) =>
      invoke('comfyui:uninstallCustomNode', nodeRepoData),
    listInstalledCustomNodes: () => invoke('comfyui:listInstalledCustomNodes'),
    openInBrowser: () => invoke('comfyui:openInBrowser'),
  },
  hermes: {
    openDashboard: (harnessSessionId?: string) => invoke('hermes:openDashboard', harnessSessionId),
    setIdleTarget: (request: HermesIdleTargetRequest | null) =>
      invoke('hermes:setIdleTarget', request ? cloneForIpc(request) : null),
  },
  mcp: {
    listServers: () => invoke('mcp:listServers'),
    startServer: (serverId: string) => invoke('mcp:startServer', serverId),
    stopServer: (serverId: string) => invoke('mcp:stopServer', serverId),
    getServerStatus: (serverId: string) => invoke('mcp:getServerStatus', serverId),
    listServerTools: (serverId: string) => invoke('mcp:listServerTools', serverId),
    invokeServerTool: (serverId: string, toolName: string, args: Record<string, unknown>) =>
      invoke('mcp:invokeServerTool', serverId, toolName, args),
    openConfig: () => send('mcp:openConfig'),
    openConfigInFolder: () => send('mcp:openConfigInFolder'),
    reloadConfig: () => invoke('mcp:reloadConfig'),
    addServer: (serverId: string, config: McpServerConfig) =>
      invoke('mcp:addServer', serverId, config),
    getServerConfig: (serverId: string) => invoke('mcp:getServerConfig', serverId),
    updateServer: (serverId: string, config: McpServerConfig) =>
      invoke('mcp:updateServer', serverId, config),
    removeServer: (serverId: string) => invoke('mcp:removeServer', serverId),
  },
  agentMode: {
    startTurn: (turnId: string, prompt: string, config: AgentModeTurnConfig) =>
      invoke('agentMode:startTurn', turnId, prompt, cloneForIpc(config)),
    cancel: (sessionId: string, turnId?: string) => invoke('agentMode:cancel', sessionId, turnId),
    resetSession: () => invoke('agentMode:resetSession'),
    deleteSession: (sessionId: string) => invoke('agentMode:deleteSession', sessionId),
    deleteTurns: (request: DeleteAgentTurnsRequest) => invoke('agentMode:deleteTurns', request),
    bootstrapSessions: () => invoke('agentMode:bootstrapSessions'),
    migrateSessions: (legacy: unknown) => invoke('agentMode:migrateSessions', cloneForIpc(legacy)),
    readSession: (id: string) => invoke('agentMode:readSession', id),
    saveSession: (record: AgentSessionRecordWire) =>
      invoke('agentMode:saveSession', cloneForIpc(record)),
    saveActiveSessionId: (id: string | null) => invoke('agentMode:saveActiveSessionId', id),
    readWorkspaceState: () => invoke('agentMode:readWorkspaceState'),
    migrateWorkspaceState: (payload: unknown) =>
      invoke('agentMode:migrateWorkspaceState', cloneForIpc(payload)),
    writeWorkspaceState: (value: unknown) =>
      invoke('agentMode:writeWorkspaceState', cloneForIpc(value)),
    readTasks: () => invoke('agentMode:readTasks'),
    saveTask: (task: AgentTask) => invoke('agentMode:saveTask', cloneForIpc(task)),
    deleteTask: (id: string) => invoke('agentMode:deleteTask', id),
    openTaskFolder: (id: string, hostPath: string) =>
      invoke('agentMode:openTaskFolder', id, hostPath),
    readDrafts: () => invoke('agentMode:readDrafts'),
    saveDraft: (draft: AgentDraft) => invoke('agentMode:saveDraft', cloneForIpc(draft)),
    deleteDraft: (agentId: string) => invoke('agentMode:deleteDraft', agentId),
    trialRunHarness: (agentId: string) => invoke('agentMode:trialRunHarness', agentId),
    discardTrialRun: (agentId: string) => invoke('agentMode:discardTrialRun', agentId),
    readTrialRuns: () => invoke('agentMode:readTrialRuns'),
    saveTrialRun: (run: TrialRunRecord) => invoke('agentMode:saveTrialRun', cloneForIpc(run)),
    importAttachment: (target: AttachmentTarget, name: string, bytes: Uint8Array) =>
      invoke('agentMode:importAttachment', target, name, bytes),
    sessionDocuments: (target: AttachmentTarget) => invoke('agentMode:sessionDocuments', target),
    indexDocument: (target: AttachmentTarget, relativePath: string, embedding: DocumentEmbedding) =>
      invoke('agentMode:indexDocument', target, relativePath, embedding),
    removeSessionDocument: (target: AttachmentTarget, relativePath: string) =>
      invoke('agentMode:removeSessionDocument', target, relativePath),
    listCapabilities: (options: {
      workspaceDir?: string
      toolSpecs?: AgentToolSpec[]
      mcpServerIds?: string[]
      embeddingModel?: string
    }) => invoke('agentMode:listCapabilities', options),
    mediaFileAction: (ref: AgentMediaFileRef, action: AgentMediaFileAction) =>
      invoke('agentMode:mediaFileAction', cloneForIpc(ref), action),
    openWorkspaceFolder: (dir: string) => invoke('agentMode:openWorkspaceFolder', dir),
    sessionFileAction: (sessionId: string, filePath: string, action: SessionFileAction) =>
      invoke('agentMode:sessionFileAction', sessionId, filePath, action),
    readSessionFile: (sessionId: string, filePath: string, full?: boolean) =>
      invoke('agentMode:readSessionFile', sessionId, filePath, full),
    sessionFileBytes: (sessionId: string, filePath: string) =>
      invoke('agentMode:sessionFileBytes', sessionId, filePath),
    onExecuteTool: (callback: (data: AgentToolExecuteRequest) => void) =>
      onPush('agentMode:executeTool', callback),
    submitToolResult: (requestId: string, result: unknown, error?: string) =>
      invoke('agentMode:toolResult', requestId, result, error),
  },
  games: {
    list: () => invoke('games:list'),
    read: (dir: string) => invoke('games:read', dir),
    create: (
      name?: string,
      options?: {
        scaffold?: boolean
        backend?: string
        startingModel?: string
        initialPrompt?: string
      },
    ) => invoke('games:create', name, options),
    publish: (dir: string, fields: { name?: string; description?: string }) =>
      invoke('games:publish', dir, fields),
    openFolder: (dir?: string) => invoke('games:openFolder', dir),
    play: (dir: string) => invoke('games:play', dir),
    openArcade: () => invoke('games:openArcade'),
    arcadeCatalog: () => invoke('games:arcadeCatalog'),
    setArcadeShown: (target: { kind: 'user' | 'sample'; id: string; shown: boolean }) =>
      invoke('games:setArcadeShown', target),
  },
  webBrowser: {
    navigate: (url: string) => invoke('webBrowser:navigate', url),
    readPage: () => invoke('webBrowser:readPage'),
    search: (query: string, maxResults?: number) => invoke('webBrowser:search', query, maxResults),
    interact: (interaction: WebBrowserInteraction) => invoke('webBrowser:interact', interaction),
    screenshot: () => invoke('webBrowser:screenshot'),
    show: () => invoke('webBrowser:show'),
    hide: () => invoke('webBrowser:hide'),
    close: () => invoke('webBrowser:close'),
    getState: () => invoke('webBrowser:getState'),
    onStateChanged: (callback: (state: WebBrowserState) => void) =>
      onRaw('webBrowser:stateChanged', callback),
  },
  screenshot: {
    listWindows: () => invoke('screenshot:listWindows'),
    captureWindow: (target: ScreenshotWindow) => invoke('screenshot:captureWindow', target),
    getPermissionStatus: () => invoke('screenshot:getPermissionStatus'),
    openPermissionSettings: () => send('screenshot:openPermissionSettings'),
  },
  channels: {
    // Local web chat — URL discovery (the chat server lives in the Python
    // backend; this only enumerates reachable addresses for the setup screen).
    // `allowLan` mirrors the bind: loopback only unless LAN access is on.
    localWeb: {
      getUrls: (port: number, allowLan: boolean): Promise<string[]> =>
        invoke('channels:localWeb:getUrls', port, allowLan),
    },
    // Channel-agnostic dispatcher. Every method is keyed by ChannelKind
    // (`'telegram'` | `'slack'` | `'discord'` | `'local-web'`) so adding a new
    // platform requires zero edits here — only a new entry in the renderer-side
    // channel registry and a Python channel module.
    saveConfig: (kind: ChannelKind, config: Record<string, string>) =>
      invoke('channel:saveConfig', kind, config),
    loadConfig: (kind: ChannelKind) => invoke('channel:loadConfig', kind),
    clearConfig: (kind: ChannelKind) => invoke('channel:clearConfig', kind),
    savePrefs: (kind: ChannelKind, prefs: { verified?: boolean; enabled?: boolean }) =>
      invoke('channel:savePrefs', kind, prefs),
    loadPrefs: (kind: ChannelKind) => invoke('channel:loadPrefs', kind),
    test: (kind: ChannelKind) => invoke('channel:test', kind),
    inject: (kind: ChannelKind, config: Record<string, string | undefined>) =>
      invoke('channel:inject', kind, config),
    detectIdentity: (kind: ChannelKind, config: Record<string, string | undefined>) =>
      invoke('channel:detectIdentity', kind, config),
    detectIdentityFromSaved: (kind: ChannelKind) => invoke('channel:detectIdentityFromSaved', kind),
    poll: (kind: ChannelKind) => invoke('channel:poll', kind),
    flushPending: (kind: ChannelKind) => invoke('channel:flushPending', kind),
    send: (
      kind: ChannelKind,
      action:
        | 'reply'
        | 'update'
        | 'photo'
        | 'video'
        | 'voice'
        | 'document'
        | 'typing'
        | 'keyboard'
        | 'editMessage'
        | 'history'
        | 'post',
      payload: Record<string, unknown>,
    ) => invoke('channel:send', kind, action, payload),
  },
  // Cloud Mode provider secrets, encrypted at rest via safeStorage in main.
  cloudProvider: {
    saveKey: (providerId: string, key: string) => invoke('cloudProvider:saveKey', providerId, key),
    getKey: (providerId: string) => invoke('cloudProvider:getKey', providerId),
    deleteKey: (providerId: string) => invoke('cloudProvider:deleteKey', providerId),
    listModels: (providerId: string, baseUrl: string, authStyle: string) =>
      invoke('cloudProvider:listModels', providerId, baseUrl, authStyle),
  },
  remoteKernel: {
    getStatus: () => invoke('remoteKernel:getStatus'),
    saveConfig: (update: RemoteKernelConfigUpdate) => invoke('remoteKernel:saveConfig', update),
    openPairing: () => invoke('remoteKernel:openPairing'),
    closePairing: () => invoke('remoteKernel:closePairing'),
    listDevices: () => invoke('remoteKernel:listDevices'),
    revokeDevice: (id: string) => invoke('remoteKernel:revokeDevice', id),
    resetPairing: () => invoke('remoteKernel:resetPairing'),
    discover: () => invoke('remoteKernel:discover'),
    pair: (request: RemoteKernelPairRequest) => invoke('remoteKernel:pair', request),
    forgetHost: () => invoke('remoteKernel:forgetHost'),
  },
  channelHost: {
    getState: () => invoke('channelHost:getState'),
    setMaster: (on: boolean) => invoke('channelHost:setMaster', on),
    setEnabled: (kind: ChannelKind, on: boolean) => invoke('channelHost:setEnabled', kind, on),
    setVerified: (kind: ChannelKind) => invoke('channelHost:setVerified', kind),
    saveConfig: (kind: ChannelKind, config: Record<string, string>) =>
      invoke('channelHost:saveConfig', kind, config),
    clearConfig: (kind: ChannelKind) => invoke('channelHost:clearConfig', kind),
    migrate: (legacy: ChannelsLegacyState) => invoke('channelHost:migrate', cloneForIpc(legacy)),
    setChannelSession: (kind: ChannelKind, sessionRef: string | null) =>
      invoke('channelHost:setChannelSession', kind, sessionRef),
    onPortAsk: (callback: (payload: ChannelPortAsk) => void) =>
      onPush('channelHost:portAsk', callback),
    portAnswer: (payload: ChannelPortAnswer) =>
      send('channelHost:portAnswer', cloneForIpc(payload)),
    portState: (state: ChannelPortState) => send('channelHost:portState', cloneForIpc(state)),
  },
  // The one whole-object exhaustiveness check: every member of this object must
  // match the manifest-derived ElectronApi exactly (path, args, result) — a
  // channel missing or drifted on any side is a build error here.
} satisfies ElectronApi)
