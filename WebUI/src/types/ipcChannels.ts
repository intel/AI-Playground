import type {
  AgentCapabilityInfo,
  AgentModeTurnConfig,
  DeleteAgentTurnsRequest,
  AgentToolExecuteRequest,
  AgentToolSpec,
  ArcadeCatalogEntry,
  AttachmentTarget,
  GameLibraryEntry,
  HermesIdleTargetRequest,
  HermesOpenDashboardResult,
  SessionFileAction,
  SessionFileBytesResult,
  SessionFileReadResult,
} from './agentIpc'
import type { AgentMediaFileAction, AgentMediaFileRef } from './agentMediaDetails'
import type {
  AgentSessionBootstrap,
  AgentSessionRecordWire,
  MountedFolderAccess,
} from './agentSessionIpc'
import type { AgentDraft, AgentTask, TrialRunRecord } from './agentTaskIpc'
import type { AgentWorkspaceState } from './agentWorkspaceIpc'
import type { ArtifactRunRequest, ArtifactRunResult } from './artifactIpc'
import type {
  ChatModelConfig,
  ChatTurnRequest,
  ChatTurnResumeResult,
  DeviceChoice,
} from './chatIpc'
import type { ChatAnswerPayload, ChatAskPayload } from './chatRequests'
import type { ComfyUICustomNodeRepoId } from './comfyuiIpc'
import type { ComputeSnapshot, ProbeReport } from './computeMetrics'
import type { LlamaCppVramInputs } from '../lib/vram/types'
import type { GroupNameProblem } from '../lib/sessionGroupName'
import type { ConversationBootstrap, ConversationSaveRequest } from './conversationIpc'
import type { DemoConfigSaveResult, DemoConfigUpdate } from './demoModeIpc'
import type { ChannelInboundMessage } from './channelIpc'
import type {
  ChannelPortAnswer,
  ChannelPortAsk,
  ChannelPortState,
  ChannelsLegacyState,
  ChannelsState,
} from './channelHostIpc'
import type { SharedUsePresetEntry } from '../lib/sharedUsePolicy'
import type { KernelEvent, KernelSnapshot, PauseReason } from './kernelEvents'
import type { CloseAnswerPayload, CloseAskPayload, InFlightWorkItem } from './lifecycleIpc'
import type { ComponentChangeRefusal, HeldComponent } from './componentChange'
import type { MediaItemsBootstrap } from './mediaItemIpc'
import type { MediaRequestPayload, MediaResponsePayload } from './mediaRequests'
import type {
  PermissionGrant,
  PermissionGrantOrigin,
  PermissionsPromptPayload,
  PermissionsPromptResponse,
} from './permissionsIpc'
import type { RagDocumentSection } from './ragDocumentIpc'
import type { MountedFolderRefusal } from '../lib/mountedFolders'
import type {
  DiscoveredHost,
  PairedDeviceInfo,
  PairingWindowInfo,
  RemoteKernelConfigUpdate,
  RemoteKernelPairRequest,
  RemoteKernelStatus,
} from './remoteKernelIpc'
import type {
  BackendLaunchSettings,
  BackendVersionWire,
  PreferencesFlushPayload,
} from './preferencesIpc'
import type {
  ArtifactMediaType,
  AssistantCapabilityDefaults,
  AudioTurnRequest,
  HarnessGameWorkspace,
  HarnessSessionRef,
  NewestArtifact,
  SessionArtifact,
  SessionCreatedFile,
  MissingWorkspace,
  SessionCreateOptions,
  SessionDeletePreview,
  SessionDocument,
  SessionFolderList,
  SessionGroup,
  SessionLastPreset,
  SessionSummary,
  SessionTurn,
  ShowMore,
  ShowMoreSection,
  Summariser,
  OverviewSummaryUpdateRow,
} from './sessionIpc'
import type { PresetSessionSettings, SelectedPreset, SessionSettingsMap } from './sessionSettings'
import type { SpeechSynthesisRequest } from './speechIpc'
import type { ChannelMessageOwner, NotificationConfig } from './notificationsIpc'
import type {
  McpServerConfig,
  McpServerInfo,
  McpStatus,
  McpToolCallResult,
  McpToolInfo,
} from './mcpIpc'
import type { ChannelKind } from '@/assets/js/store/channels/types'
import type { ModelLibraryScan } from '@/assets/js/models/types'
import type { ModelLists, ModelPaths } from '@/assets/js/store/models'
import type { DocumentEmbedding, EmbedInquiry, IndexedDocument } from '@/types/rag'
import type { PhisonKmIngestConfig, WarmupRequest } from './phisonKmRag'

export type IpcOwner = 'main' | 'channels'
export type IpcKind = 'invoke' | 'send' | 'push'

export type InvokeRow<A extends readonly unknown[] = readonly unknown[], R = unknown> = {
  kind: 'invoke'
  owner: IpcOwner
  args: A
  result: R
  /** Optional bridge member-name override when the naming convention does not fit. */
  member?: string
  /** `true` to place a namespaced channel's member at the top level (like `kernel:getSnapshot`). */
  flat?: boolean
}

export type SendRow<A extends readonly unknown[] = readonly unknown[]> = {
  kind: 'send'
  owner: IpcOwner
  args: A
  /** `true` to place a namespaced channel's member at the top level (flat), like `lifecycle:reportWork`. */
  flat?: boolean
  member?: string
}

export type PushRow<P = unknown> = {
  kind: 'push'
  owner: IpcOwner
  payload: P
  /** `true` for the five raw `ipcRenderer.on` listeners that return void instead of an unsubscribe. */
  raw?: boolean
  member?: string
}

/** An M→R ask is two rows — a push for the question, an invoke for the answer (`chat:ask`/`chat:answer`). */
export type IpcRow = InvokeRow | SendRow | PushRow

export type IpcOk = { success: true }
export type IpcFail = { success: false; error: string }
export type IpcMutationResult = IpcOk | IpcFail
export type IpcDataResult<T> = { success: true; data: T } | IpcFail
/** Success carries named fields beyond `success` itself (e.g. `{ url: string }`, `{ filepath: string }`). */
export type IpcOkWith<Fields> = ({ success: true } & Fields) | IpcFail
/** Like `IpcOkWith`, but a refused Session Group name says which rule it broke. */
export type IpcGroupNameResult<Fields> =
  ({ success: true } & Fields) | (IpcFail & { nameProblem?: GroupNameProblem })
/** A Component change: done, or refused because work holds the Component, or failed. */
export type ComponentChangeResult = IpcOk | (IpcFail & { refusal?: ComponentChangeRefusal })
export type IpcStatusError = { status: 'error'; error: string }
/** `GET /v1/models` from main. A failure keeps the provider status and body. */
export type CloudModelListResult =
  | { success: true; data: Record<string, unknown>[] }
  | { success: false; error: string; status?: number; body?: string }
  /** No stored key for the provider — the request was never sent. */
  | { success: false; error: 'missing-key'; missingKey: true }

// Structural mirrors of the Electron dialog option/result shapes the rows below
// carry — stated literally so this file never imports from the 'electron' package.
export type OpenDialogOptions = {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: Array<{ name: string; extensions: string[] }>
  properties?: Array<
    | 'openFile'
    | 'openDirectory'
    | 'multiSelections'
    | 'showHiddenFiles'
    | 'createDirectory'
    | 'promptToCreate'
    | 'noResolveAliases'
    | 'treatPackageAsDirectory'
    | 'dontAddToRecent'
  >
}
export type OpenDialogResult = { canceled: boolean; filePaths: string[] }
export type SaveDialogOptions = {
  title?: string
  defaultPath?: string
  filters?: Array<{ name: string; extensions: string[] }>
}
export type SaveDialogResult = { canceled: boolean; filePath?: string }
export type MessageBoxOptions = {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning'
  buttons?: string[]
  defaultId?: number
  title?: string
  message: string
  detail?: string
  checkboxLabel?: string
  checkboxChecked?: boolean
}
export type MessageBoxResult = { response: number; checkboxChecked: boolean }

export const CHANNELS = {
  /** Hydrate the conversation store once before mount: thread files, metadata, last main key. */
  'conversations:bootstrap': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ConversationBootstrap | IpcStatusError,
  },
  /** One-shot upload of the legacy localStorage Pinia state; same result shape as bootstrap. */
  'conversations:migrate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as ConversationBootstrap | IpcStatusError,
  },
  /** Upsert one thread file (user mutations; the turn engine has its own writer). */
  'conversations:save': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ConversationSaveRequest],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete one thread file by conversation id. */
  'conversations:delete': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Persist the last-used main-thread key. */
  'conversations:saveLastMainKey': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string | null],
    result: null as unknown as IpcMutationResult,
  },
  /** Hydrate the media-gallery records once before mount: item files plus the ordered index. */
  'mediaItems:bootstrap': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as MediaItemsBootstrap | IpcStatusError,
  },
  /** One-shot legacy upload of the localStorage gallery; same result shape as bootstrap. */
  'mediaItems:migrate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown[]],
    result: null as unknown as MediaItemsBootstrap | IpcStatusError,
  },
  /** Upsert gallery record files plus their index entries (user mutations only). */
  'mediaItems:save': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete gallery record files and their index entries by id. */
  'mediaItems:delete': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Every Session of the active root (demo or real), newest first, its Session Groups and "show more" choices. */
  'sessions:list': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{
      sessions: SessionSummary[]
      groups: SessionGroup[]
      showMore: ShowMore
    }>,
  },
  /**
   * Create a Session and lay out its Session Folder, optionally already in a Session Group. It
   * starts reachable, with `notify` in its Assistant settings (from `defaultCapabilities`), and
   * with a copy of the Session Settings — selected preset and picked Agent included — of the
   * Session `settingsFrom` names, if any.
   */
  'sessions:create': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [groupId?: string, options?: SessionCreateOptions],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /** One Session's row plus its display timeline, and the artifact URLs whose file is gone. */
  'sessions:open': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{
      session: SessionDocument
      missingFiles: string[]
      lastPreset: SessionLastPreset | null
    }>,
  },
  /**
   * The open Session's artifact URLs whose file is gone, re-read after a Session change: a
   * later turn may have re-created a file that was missing when the Session was opened.
   */
  'sessions:missingArtifacts': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ missingFiles: string[] }>,
  },
  /** Give a Session a user-chosen title. */
  'sessions:rename': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /**
   * Make a Session reachable from Channels or not; turning it on adds `notify` to its Assistant
   * settings (from `defaultCapabilities` when they name none) and is refused while it uses the
   * real system shell. Pushes `session-changed`.
   */
  'sessions:setReachable': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, boolean, AssistantCapabilityDefaults?],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /**
   * One-shot upgrade: Home Agent threads become ungrouped Reachable Sessions, and the thread
   * `routingKey` names becomes every Channel's Channel Session (`channelSession`, null when none
   * was set or the migration already ran).
   */
  'sessions:migrateHomeAgentThreads': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [{ routingKey: string | null } & AssistantCapabilityDefaults],
    result: null as unknown as IpcOkWith<{ channelSession: string | null }>,
  },
  /** The workspace folders the real system shell is on; a Reachable Session in one stops being reachable. */
  'sessions:setRealShellFolders': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Pin or unpin a Session; pushes `session-changed`. */
  'sessions:pin': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, boolean],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /**
   * Include a Session in Overviews or not. With a request, enabling starts the first Overview
   * Summary update from the whole history and opting out cancels it and deletes the summary;
   * without one it only records consent, as before. Pushes `session-changed`.
   */
  'sessions:setIncludedInOverviews': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, boolean, Summariser?],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /**
   * Run the Overview Summary update again without a new turn, after a failure or on a refresh.
   * The request carries the renderer-resolved local model and the Session's reply language.
   * Pushes `session-changed` when it settles.
   */
  'sessions:refreshOverviewSummary': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, Summariser],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /**
   * Retry the Overview Summary update a settled turn's details row names, without a new turn,
   * and write the new outcome back onto that same History Entry. Pushes `session-changed`.
   */
  'sessions:retryOverviewUpdate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, Summariser],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /**
   * Resume the pending update markers an interrupted run left behind, on launch. Only pending
   * entries are rerun; a failed update is left for its Retry or a later turn. Pushes
   * `session-changed` for each Session it resumes.
   */
  'sessions:resumePendingOverviewUpdates': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [Summariser],
    result: null as unknown as IpcDataResult<{ resumed: string[] }>,
  },
  /**
   * The per-turn Overview Summary update outcomes of a Session's History Entries, which a
   * settled chat or agent turn's details row shows. `pending` is a durable marker.
   */
  'sessions:overviewUpdates': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcDataResult<{ updates: OverviewSummaryUpdateRow[] }>,
  },
  /**
   * Add a host folder to a Session's folder list, read-only; `refusal` says why it was not added
   * (too broad, the home folder, or overlapping an entry). Pushes `session-changed`.
   */
  'sessions:addFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcOkWith<{
      list: SessionFolderList
      refusal?: MountedFolderRefusal
    }>,
  },
  /** Take a folder off a Session's list, never the Workspace; its files stay. Pushes `session-changed`. */
  'sessions:removeFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcOkWith<{ list: SessionFolderList }>,
  },
  /** Make a listed folder read-only or read-write; the Workspace stays read-write. Pushes `session-changed`. */
  'sessions:setFolderAccess': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, MountedFolderAccess],
    result: null as unknown as IpcOkWith<{ list: SessionFolderList }>,
  },
  /**
   * Star a listed folder as the Workspace (made read-write if it was not); refused while the
   * Session has a turn in flight, and on a Hermes Session after its first turn (ADR-0018).
   * Nothing already written moves. Pushes `session-changed`.
   */
  'sessions:starFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcOkWith<{ list: SessionFolderList; madeReadWrite: boolean }>,
  },
  /** The Session's Workspace when it is a user folder that no longer exists; null otherwise. */
  'sessions:missingWorkspace': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ missing: MissingWorkspace | null }>,
  },
  /**
   * Point a missing Workspace at the folder the user located, keeping its id and slug; a refused
   * folder leaves the list as it was. Pushes `session-changed`.
   */
  'sessions:locateWorkspace': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcOkWith<{
      list: SessionFolderList
      refusal?: MountedFolderRefusal
    }>,
  },
  /** Star a fresh app-created Workspace in place of a missing one. Pushes `session-changed`. */
  'sessions:startNewWorkspace': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ list: SessionFolderList }>,
  },
  /**
   * Show a listed folder in the OS file manager, the Workspace when no folder id is given; the
   * app-created Workspace is created first, so this works before the first turn.
   */
  'sessions:openFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string | undefined],
    result: null as unknown as IpcMutationResult,
  },
  /** Pick an Agent in a Session's prompt bar, or `null` for Assistant; pushes `session-changed`. */
  'sessions:pickAgent': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string | null],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /** Name a new Session Group and move the Session into it; pushes `session-changed` and `session-groups-changed`. */
  'sessions:createGroup': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcGroupNameResult<{
      group: SessionGroup
      session: SessionSummary
    }>,
  },
  /** Move a Session into a Session Group, or out of its own with `null`; pushes `session-changed`. */
  'sessions:moveToGroup': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string | null],
    result: null as unknown as IpcOkWith<{ session: SessionSummary }>,
  },
  /** Rename a Session Group; a name taken by another Group, ignoring case, fails. Pushes `session-groups-changed`. */
  'sessions:renameGroup': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcGroupNameResult<{ group: SessionGroup }>,
  },
  /** Delete a Session Group; its Sessions stay and leave it, each pushing `session-changed`. Pushes `session-groups-changed`. */
  'sessions:deleteGroup': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Expand or collapse a Session Group's header; pushes `session-groups-changed`. */
  'sessions:setGroupExpanded': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, boolean],
    result: null as unknown as IpcOkWith<{ group: SessionGroup }>,
  },
  /** Remember whether a shortened panel section lists every Session; pushes `session-groups-changed`. */
  'sessions:setShowMore': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ShowMoreSection, boolean],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete a Session: its listed app-created Workspace to the Trash, its internal storage gone. */
  'sessions:delete': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** What deleting the Session would move to the Trash, for its delete dialog. */
  'sessions:deletePreview': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ preview: SessionDeletePreview }>,
  },
  /** Save a developer-only Bug Report zip for the Session; `path` is null when the user cancels. */
  'sessions:saveBugReport': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ path: string | null }>,
  },
  /** Reveal a saved Bug Report in the OS file manager. */
  'sessions:revealBugReport': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * The Session's Harness Session for an agent preset (minted on first use) and its workspace;
   * a games preset passes its game folder instead of working in `files/`.
   */
  'sessions:harnessSession': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, HarnessGameWorkspace?],
    result: null as unknown as IpcOkWith<{ harness: HarnessSessionRef }>,
  },
  /** A fresh Harness Session for one Task Run of the Session, working in its `files/`. */
  'sessions:taskRunHarness': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ harness: HarnessSessionRef }>,
  },
  /** Save settled display messages into a Session's timeline, replacing ones with the same id. */
  'sessions:saveTimelineMessages': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, unknown[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Take display messages out of a Session's timeline — the turn a regenerate replaces. */
  'sessions:removeTimelineMessages': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Mark display messages hidden: still in the file, only the timeline view leaves them out. */
  'sessions:addHiddenMessages': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Bring every hidden message of one Session back into its timeline view. */
  'sessions:clearHiddenMessages': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Bring every hidden message of every Session back into its timeline view. */
  'sessions:clearAllHiddenMessages': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [],
    result: null as unknown as IpcMutationResult,
  },
  /** Replace a Session's chat transcript (a removed or cleared message); other turns stay. */
  'sessions:saveChatTranscript': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, unknown[]],
    result: null as unknown as IpcMutationResult,
  },
  /** Settle a Text-to-Speech / Speech-to-Text turn: audio into files/, a History Entry, the timeline. */
  'sessions:recordAudioTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AudioTurnRequest],
    result: null as unknown as IpcOkWith<{ session: SessionDocument }>,
  },
  /** The gallery: every Session's artifacts whose file still exists, newest first. */
  'sessions:listArtifacts': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ artifacts: SessionArtifact[] }>,
  },
  /** The documents: every file the Sessions' agent turns wrote, latest write per file winning. */
  'sessions:listCreatedFiles': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ files: SessionCreatedFile[] }>,
  },
  /** Move one artifact's file to the Trash (session id, its media URL); its History Entry stays. */
  'sessions:deleteArtifact': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcMutationResult,
  },
  /** Open one artifact's file with the OS default application (session id, its media URL). */
  'sessions:openArtifact': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * A Session's Session Settings, every preset's at once (ADR-0004), plus the preset its
   * prompt bar last sat on.
   */
  'sessions:readSettings': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{
      settings: SessionSettingsMap
      selectedPreset: SelectedPreset | null
    }>,
  },
  /** Replace one preset's Session Settings in a Session. */
  'sessions:writePresetSettings': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, PresetSessionSettings],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * Record the preset the Session's prompt bar last sat on — the preset a new Session
   * created from it, and reopening it, start on. Null clears it.
   */
  'sessions:writeSelectedPreset': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, SelectedPreset | null],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * The default-GPU override: replace the named services' device picks in every
   * Session's stored bags (a chat/agent bag's `values.devices`, a ComfyUI bag's
   * `values.settings.devices`), leaving picks the services don't name untouched.
   */
  'sessions:rewriteDevicePicks': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [Record<string, DeviceChoice>],
    result: null as unknown as IpcMutationResult,
  },
  /** Claim the Session for a turn the renderer runs itself (audio); fails while it has one. */
  'sessions:beginTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, SessionTurn],
    result: null as unknown as IpcMutationResult,
  },
  /** Release the Session from that turn (session id, turn id). */
  'sessions:endTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcMutationResult,
  },
  /** The Session's newest artifact of a media type, across every preset; null when it has none. */
  'sessions:newestArtifact': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, ArtifactMediaType],
    result: null as unknown as IpcOkWith<{ artifact: NewestArtifact | null }>,
  },
  /** All preference sections at once; the file is small, so every store picks its own. */
  'preferences:read': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { success: true; sections: Record<string, unknown> } | IpcFail,
  },
  /** One-shot legacy upload of one section; writes only when the section is absent. */
  'preferences:migrate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, unknown],
    result: null as unknown as IpcMutationResult,
  },
  /** Replace one store's section in the kernel-owned preferences file. */
  'preferences:write': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, unknown],
    result: null as unknown as IpcMutationResult,
  },
  /** Quit asks the window to write its debounced preferences: the teardown never runs `beforeunload`. */
  'preferences:flushAsk': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as PreferencesFlushPayload,
  },
  /** The window's flush ack, keyed by requestId; sent even when flushing failed. */
  'preferences:flushDone': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [PreferencesFlushPayload],
  },
  /** The indexed RAG document list; `section: null` means never-migrated, not failed. */
  'ragDocuments:read': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { success: true; section: RagDocumentSection | null } | IpcFail,
  },
  /** One-shot legacy upload of the document list; writes only when the file is absent. */
  'ragDocuments:migrate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as IpcMutationResult,
  },
  /** Replace the whole indexed document list. */
  'ragDocuments:write': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * Keep a document a remote-kernel thin client sent (its name and bytes) where the indexer can
   * read it; answers the path to index. The client's own path means nothing on this machine.
   */
  'ragDocuments:upload': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, Uint8Array],
    result: null as unknown as { success: true; path: string } | IpcFail,
  },
  /** Run one agent turn on the Pi harness; the stream crosses the kernel bus. */
  'agentMode:startTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, AgentModeTurnConfig],
    result: null as unknown as IpcMutationResult,
  },
  /** Abort one Agent Session's open turn; a turn id narrows it to that turn. */
  'agentMode:cancel': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string?],
    result: null as unknown as void,
  },
  /** Hard-reset the live Pi session and its workspace runtime. */
  'agentMode:resetSession': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Delete one session's record file and main-side Pi state. */
  'agentMode:deleteSession': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete Assistant turns from their Harness Session and the Session's timeline. */
  'agentMode:deleteTurns': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [DeleteAgentTurnsRequest],
    result: null as unknown as IpcOkWith<{ unrestorable: string[] }>,
  },
  /** Hydrate the session-panel records once before mount: session files plus the active id. */
  'agentMode:bootstrapSessions': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as AgentSessionBootstrap | IpcStatusError,
  },
  /** One-shot upload of the legacy persisted sessions; same result shape as bootstrap. */
  'agentMode:migrateSessions': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as AgentSessionBootstrap | IpcStatusError,
  },
  /** One session record as saved; null when it has no file. Another window saved it. */
  'agentMode:readSession': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as AgentSessionRecordWire | null | IpcFail,
  },
  /** Upsert one session record file plus its index entry. */
  'agentMode:saveSession': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AgentSessionRecordWire],
    result: null as unknown as IpcMutationResult,
  },
  /** Persist the active session id (null clears it). */
  'agentMode:saveActiveSessionId': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string | null],
    result: null as unknown as IpcMutationResult,
  },
  /** The last-used workspace pointers; `section: null` means never-migrated, not failed. */
  'agentMode:readWorkspaceState': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { success: true; section: AgentWorkspaceState | null } | IpcFail,
  },
  /** One-shot legacy upload of the workspace pointers; writes only when absent. */
  'agentMode:migrateWorkspaceState': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as IpcMutationResult,
  },
  /** Replace the whole workspace-pointer section. */
  'agentMode:writeWorkspaceState': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as IpcMutationResult,
  },
  /** Every saved Task; an absent file reads as none, an unreadable one fails. */
  'agentMode:readTasks': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ tasks: AgentTask[] }>,
  },
  /** Insert a Task, or replace the one with its id. */
  'agentMode:saveTask': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AgentTask],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete one Agent and its Draft; the sessions it created stay. */
  'agentMode:deleteTask': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Show one of a saved Agent's Mounted Folders in the file manager; refuses any other path. */
  'agentMode:openTaskFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcMutationResult,
  },
  /** Every Agent's Draft; an absent file reads as none, an unreadable one fails. */
  'agentMode:readDrafts': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ drafts: AgentDraft[] }>,
  },
  /** Insert an Agent's Draft, or replace the one it has. */
  'agentMode:saveDraft': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AgentDraft],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete an Agent's Draft, by Agent id. */
  'agentMode:deleteDraft': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** A fresh Harness Session in the Agent's scratch folder; its previous Trial Run is thrown away. */
  'agentMode:trialRunHarness': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ harness: HarnessSessionRef }>,
  },
  /** Throw the Agent's Trial Run away, with its folder and Harness Session, by Agent id. */
  'agentMode:discardTrialRun': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Every Trial Run whose progress was kept, for a window picking them up after a reload. */
  'agentMode:readTrialRuns': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ trialRuns: TrialRunRecord[] }>,
  },
  /** Keep where a Trial Run is; ignored once it was thrown away or a newer one replaced it. */
  'agentMode:saveTrialRun': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [TrialRunRecord],
    result: null as unknown as IpcMutationResult,
  },
  /** Keep a copy of an attached file (`attachmentsFolderFor`); the answer is how a prompt names it. */
  'agentMode:importAttachment': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AttachmentTarget, string, Uint8Array],
    result: null as unknown as { success: true; path: string } | IpcFail,
  },
  /** The Attached Documents of a Session (or a game folder), as `attachments/<file>` paths. */
  'agentMode:sessionDocuments': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AttachmentTarget],
    result: null as unknown as string[],
  },
  /** Split and embed an attached document now, so the first `rag` call on it is fast. */
  'agentMode:indexDocument': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AttachmentTarget, string, DocumentEmbedding],
    result: null as unknown as IpcMutationResult,
  },
  /** Delete an attached document's Session copy, so later turns no longer see it. */
  'agentMode:removeSessionDocument': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AttachmentTarget, string],
    result: null as unknown as IpcMutationResult,
  },
  /** Open, reveal, drag or save a session's generated file: the workspace copy, else the app copy. */
  'agentMode:mediaFileAction': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [AgentMediaFileRef, AgentMediaFileAction],
    result: null as unknown as IpcMutationResult,
  },
  /** Open a workspace folder in the OS file manager. */
  'agentMode:openWorkspaceFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * Open, reveal or delete a file an agent turn wrote, addressed the way the model wrote it:
   * workspace-relative, or under a sandbox mount. Main resolves the path against the
   * session's own folders and refuses anything outside them (agent/sessionFileAction.ts).
   */
  'agentMode:sessionFileAction': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, SessionFileAction],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * Read a file an agent turn wrote as UTF-8 text, for the transcript's inline
   * preview. Same path validation as sessionFileAction (agent/sessionFileAction.ts);
   * the content is the file's first 10 lines under a 16 KB ceiling — `full`
   * drops the line cap and raises the ceiling to 1 MB — and `truncated` says
   * when either limit bit. A file gone from disk fails with `missing: true`.
   */
  'agentMode:readSessionFile': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, boolean | undefined],
    result: null as unknown as SessionFileReadResult,
  },
  /**
   * A file an agent turn wrote, whole, for a remote-kernel thin client to open or reveal a
   * copy of on its own desktop. Same path validation as sessionFileAction.
   */
  'agentMode:sessionFileBytes': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as SessionFileBytesResult,
  },
  /** What the agent could be equipped with, for the Capabilities checkboxes. */
  'agentMode:listCapabilities': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [
      {
        workspaceDir?: string
        toolSpecs?: AgentToolSpec[]
        mcpServerIds?: string[]
        embeddingModel?: string
      },
    ],
    result: null as unknown as AgentCapabilityInfo[],
  },
  /** Main hands a renderer-implemented tool call to the window to run. */
  'agentMode:executeTool': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as AgentToolExecuteRequest,
  },
  /** The renderer's answer to an executeTool dispatch, keyed by requestId. */
  'agentMode:toolResult': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, unknown, string?],
    result: null as unknown as void,
    // `as const` keeps the override a literal: the row type's `member?: string`
    // context would widen it to string, collapsing the bridge's key remap.
    member: 'submitToolResult' as const,
  },

  // ── Chat turns (step 6): the engine runs in main, the stream is kernel events ──

  /** Submit one resolved chat turn; the engine streams chunks on the kernel bus. */
  'chat:submitTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChatTurnRequest],
    result: null as unknown as { success: true; turnId: string } | IpcFail,
  },
  /** Rehydrate a (re)connecting renderer's live turn from the bus snapshot. */
  'chat:resumeTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as ChatTurnResumeResult,
  },
  /** Abort the running turn for a conversation, if any. */
  'chat:cancelTurn': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as { success: true },
  },
  /** The renderer's answer to a `chat:ask` question, keyed by requestId. */
  'chat:answer': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChatAnswerPayload],
    result: null as unknown as void,
  },
  /** Main asks the window for the one answer a chat tool needs (speech seam, confirm cards). */
  'chat:ask': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as ChatAskPayload,
  },

  // ── Artifact pipeline (step 5): resolved runs in, settled results out ──

  /** Submit one resolved artifact run; the runner owns readiness and settlement. */
  'artifact:run': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ArtifactRunRequest, { queue?: 'turn' | 'queue' }?],
    result: null as unknown as ArtifactRunResult,
  },
  /** Cancel the active run, or one in-flight run by id. */
  'artifact:cancel': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string?],
    result: null as unknown as void,
  },
  /** The renderer's answer to an `artifact:request`, keyed by requestId. */
  'artifact:respond': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [MediaResponsePayload],
    result: null as unknown as void,
  },
  /** Main asks the renderer for the model pre-flight and download consent. */
  'artifact:request': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as MediaRequestPayload,
  },

  // ── Permissions (step 13): policy in main, dialogs in the renderer ──

  /** Model-download consent; a Chat turn names its conversation, which shows the download card. */
  'permissions:requestDownload': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown[], { conversationKey?: string }?],
    result: null as unknown as
      { success: true } | { success: false; error: string; cancelled?: boolean },
  },
  /** The high-memory / video-VRAM gate; a confirmed "do not show again" records a grant. */
  'permissions:requestVramWarning': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [{ presetName: string; message: string }],
    result: null as unknown as { success: true; confirmed: boolean } | IpcFail,
  },
  /** Every recorded consent grant (Settings → Permissions). */
  'permissions:list': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { success: true; grants: PermissionGrant[] } | IpcFail,
  },
  /** Record a grant (a remember tick or a Settings pre-grant). */
  'permissions:grant': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, PermissionGrantOrigin],
    result: null as unknown as { success: true; grant: PermissionGrant } | IpcFail,
  },
  /** Remove one grant by key. */
  'permissions:revoke': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Put a revoked grant back exactly as it was (Settings → Permissions undo). */
  'permissions:restore': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [PermissionGrant],
    result: null as unknown as { success: true; grant: PermissionGrant } | IpcFail,
  },
  /** One-shot upload of the legacy persisted grants. */
  'permissions:migrate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [Record<string, PermissionGrant>],
    result: null as unknown as IpcMutationResult,
  },
  /** The renderer's answer to a `permissions:prompt`, keyed by requestId. */
  'permissions:respond': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [PermissionsPromptResponse],
    result: null as unknown as void,
  },
  /**
   * A confirmation card for a conversation opened (`true`, with what it asks) or settled
   * (`false`); a pausable Turn Queue member of that conversation gives up its place meanwhile.
   */
  'permissions:awaitingUser': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string, boolean, PauseReason?],
  },
  /** Main asks the window to show a consent dialog (download modal, VRAM warning). */
  'permissions:prompt': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as PermissionsPromptPayload,
  },
  /** The agent session that sent a channel message (kind, platform message ref); null for none. */
  'notifications:lookupMessage': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind, string],
    result: null as unknown as ChannelMessageOwner | null,
  },
  /** Puts a posted Start Prompt Request in the message map, so a late reply is told it expired. */
  'notifications:recordStartPromptRequest': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind, string],
    result: null as unknown as void,
  },
  /** The Channel state main's Notifier delivers through; pushed on every change. */
  'notifications:setConfig': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [NotificationConfig],
  },

  // ── Flat members (no `prefix:` — these sit at the top level of electronAPI) ──
  // Service lifecycle, machine-level settings and hardware probing. Many return
  // raw data rather than envelopes; the rows state what each handler really answers.

  /** All registered backend services with status, devices and installed versions. */
  getServices: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ApiServiceInformation[],
  },
  /** Loopback auth token for a service's HTTP API; '' for services without one. */
  getBackendAuthToken: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as string,
  },
  /** Apply launch flags / version pins to a service; it relaunches on the next start. */
  updateServiceSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ServiceSettings],
    result: null as unknown as void,
  },
  /** Remove a service's installed files; refused while work holds it. */
  uninstall: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as ComponentChangeResult,
  },
  /** Persist and apply the selected inference device for a service. */
  selectDevice: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as void,
  },
  /** Persist and apply the selected STT device (the OpenVINO whisper sub-device). */
  selectSttDevice: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as void,
  },
  /** Re-probe a service's available devices. */
  detectDevices: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as void,
  },
  /** Start a service; 'failed' when it is unknown or the registry is not up yet. */
  startService: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as BackendStatus,
  },
  /** Stop a service; 'failed' when it is unknown or the registry is not up yet. */
  stopService: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as BackendStatus,
  },
  /** Install/update a service; progress streams as `serviceSetUpProgress` events. Refused while work holds it. */
  setUpService: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [BackendServiceName],
    result: null as unknown as ComponentChangeResult,
  },
  /** Whether a Component may be changed now; a refusal names the work, so a caller can ask before stopping it. */
  componentChangeAdmission: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [BackendServiceName],
    result: null as unknown as ComponentChangeResult,
  },
  /** The pinned release for a service: remote versions file, local fallback. */
  resolveBackendVersion: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [BackendServiceName],
    result: null as unknown as BackendVersionWire | undefined,
  },
  /** The version actually installed for a service, if any. */
  getInstalledBackendVersion: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [BackendServiceName],
    result: null as unknown as { releaseTag?: string; version?: string } | undefined,
  },
  /** The GitHub repository this build was produced from (settings footer link). */
  getGitHubRepoUrl: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string,
  },
  /** Load the chat backend (LLM + embedding) for a model and admit the GPU window. */
  ensureBackendReadiness: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [
      string,
      string,
      string?,
      number?,
      string?,
      boolean?,
      { remember?: boolean; device?: DeviceChoice }?,
    ],
    result: null as unknown as IpcMutationResult & { service?: ApiServiceInformation },
  },
  /** Arm/disarm the last-load snapshot (cloud turns disarm it for the duration). */
  setLastChatBackendLoadActive: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [boolean],
    result: null as unknown as IpcOk,
  },
  /** Persist the last successful chat-backend load for swap-back reloads. */
  rememberChatBackendLoad: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [NonNullable<ChatModelConfig['readiness']>],
    result: null as unknown as IpcMutationResult,
  },
  /** App locale plus the settings.json language override. */
  getLocaleSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as LocaleSettings,
  },
  /**
   * Merge updates into the machine-level settings.json and persist it. Refuses the three Demo Mode
   * keys, which only the `demoMode:*` rows change.
   */
  updateLocalSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [Partial<LocalSettings>],
    result: null as unknown as IpcMutationResult,
  },
  /** The whole machine-level settings object. */
  getLocalSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as LocalSettings,
  },
  /** The `--start-page=` launch value, or null to leave the persisted mode untouched. */
  getInitialPage: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ModeType | null,
  },
  /** Why this window was last reloaded after its page crashed, once; null otherwise. */
  takeCrashRecoveryNotice: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string | null,
  },
  /** Demo-mode flags and profile. */
  getDemoModeSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as DemoModeSettings,
  },
  /** Boot handshake: model paths/lists, app version, model-folder writability. */
  getInitSetting: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as SetupData | undefined,
  },
  /** The backendServices store's settings.json slice: launch flags, version pins, device map. */
  getBackendLaunchSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as BackendLaunchSettings,
  },
  /** One-shot upload of the pre-step-8 renderer launch flags; only defaults are written. */
  migrateBackendLaunchSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [unknown],
    result: null as unknown as IpcMutationResult,
  },
  /** Hardware probe plus product-mode recommendation for the setup wizard. */
  detectHardwareForModeRecommendation: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as HardwareRecommendationResult,
  },
  /** Whether a Phison SSD is installed (Windows probe; a settings flag can force it). */
  detectPhisonSsd: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { detected: boolean },
  },
  /** Which OEM this machine came from, for partner co-branding. */
  detectOem: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { vendor: string; manufacturer: string; overridden: boolean },
  },
  /**
   * Whether an Acer Camera Direct process is running. False unless this machine
   * is Acer (firmware or the OEM vendor override), and false off Windows.
   */
  'cameraCapture:isDirectRunning': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as boolean,
  },
  /** Bind Alt+Shift+C to the open capture dialog. Returns whether the OS accepted it. */
  'cameraCapture:registerShortcut': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as boolean,
  },
  /** Release Alt+Shift+C. Safe when the shortcut was never registered. */
  'cameraCapture:unregisterShortcut': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Fired when Alt+Shift+C is pressed while the capture dialog holds the shortcut. */
  'cameraCapture:shortcut': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as null,
  },
  /** Pull preset updates from the configured remote repository into the install. */
  updatePresetsFromIntelRepo: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as UpdatePresetsFromIntelResult,
  },
  /** Reload the preset catalog (base + mode files, partner-filtered); [] on read failure. */
  reloadPresets: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { content: string; image: string | null }[],
  },
  /** The user's presets directory under Documents, created when missing. */
  getUserPresetsPath: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string,
  },
  /** The user's saved presets with content and cover image; [] on read failure. */
  loadUserPresets: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { content: string; image: string | null }[],
  },
  /** Write one user preset file (its `name` field names it); false on failure. */
  saveUserPreset: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as boolean,
  },
  /** Delete the user preset file named after `name`; true when none is left. */
  deleteUserPreset: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as boolean,
  },
  /** The resolved model catalog — remote models.json when reachable, local fallback. */
  loadModels: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as Model[],
  },
  /** Point the model directories somewhere new; the fresh scan comes back. */
  updateModelPaths: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ModelPaths],
    result: null as unknown as ModelLists,
  },
  /** Reset the model directories to the install defaults. */
  restorePathsSettings: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Downloaded GGUF LLM names, `---`-normalized to `owner/repo` paths. */
  getDownloadedGGUFLLMs: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string[],
  },
  /** Downloaded OpenVINO LLM model names. */
  getDownloadedOpenVINOLLMModels: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string[],
  },
  /** Downloaded embedding models across the local backends. */
  getDownloadedEmbeddingModels: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as Model[],
  },
  /** Available ComfyUI weights of one type, as relative paths under its directory. */
  getComfyUIModels: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as string[],
  },
  /** Whole-library scan: every model with absolute path, size and mtime. */
  scanModelLibrary: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ModelLibraryScan,
  },
  /** Reveal a model file in the OS file manager (path validated first). */
  showModelInFolder: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Permanently delete a model and its mirrored copies (path validated first). */
  deleteModelPath: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Split and index one document in the langchain utility process. */
  addDocumentToRAGList: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [IndexedDocument, PhisonKmIngestConfig?],
    result: null as unknown as IndexedDocument,
  },
  /** Embed a prompt against the checked documents for retrieval. */
  embedInputUsingRag: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [EmbedInquiry],
    result: null as unknown as LangchainDocument[],
  },
  /** Prefill the KV cache with a document's merged groups (Phison KM warmup). */
  warmupKVCacheForDocument: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [WarmupRequest],
    result: null as unknown as IpcOk,
  },
  /** Stop the KM warmup in flight; the document being prefilled is dropped mid-prefill. */
  cancelKmWarmup: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOk,
  },
  /** The embedding sub-server URL for a backend, or the service's base URL. */
  getEmbeddingServerUrl: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ url: string }>,
  },
  /** Start the embedding sub-server for a model if it is not up yet. */
  ensureEmbeddingServerReady: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcMutationResult,
  },
  /** Laminar tracing settings (external/laminar.dev.json), or null when tracing is off. */
  getLaminarConfig: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as LaminarConfig | null,
  },
  /** The newest GPU/host memory sample, collected on demand if the sampler has none yet. */
  getComputeMetrics: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ComputeSnapshot | null,
  },
  /** GGUF facts the VRAM estimator needs, read from disk or from the model's header on HuggingFace. */
  getLlamaCppVramInputs: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, (string | undefined)?],
    result: null as unknown as LlamaCppVramInputs | null,
  },
  /** Which GPU probes resolved, and why the last one failed. See docs/compute-resource-metrics.md. */
  getComputeMetricsDiagnostics: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ProbeReport,
  },
  /** Default ComfyUI launch flags for the backend-settings box. */
  getComfyUiDefaultParameters: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string,
  },
  /** Default llama-server launch flags for the backend-settings box. */
  getLlamaCppDefaultParameters: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string,
  },
  /** The user's home folder, which the Mounted Folders picker refuses as too broad. */
  getHomePath: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string,
  },
  /** The OS platform (`process.platform`). */
  getPlatform: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as NodeJS.Platform,
  },
  /** Whether a path exists; undefined when the caller's window is already gone. */
  existsPath: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as boolean | undefined,
  },
  /** Whether a path is an existing folder, symlinks followed — what a Mounted Folder must be. */
  isFolderPath: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as boolean,
  },

  // ── Media files: app-owned media dirs, renderer-supplied payloads ──

  /** Persist an attached image into the media input dir; answers `input/<file>`. */
  saveImageToMediaInput: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as string,
  },
  /** Persist an attached audio clip into the media input dir; answers `input/<file>`. */
  saveAudioToMediaInput: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as string,
  },
  /** Write one generated audio clip under the app's audio dir (suffix on name clash). */
  saveGeneratedAudio: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, { overwrite?: boolean }?],
    result: null as unknown as IpcOkWith<{ filePath: string }>,
  },
  /** Read an audio file under the app's audio dir back as a data URI (path-confined). */
  readLocalAudioAsDataUri: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOkWith<{ dataUri: string }>,
  },
  /** Delete a generated audio file, confined to the app's audio dir. */
  deleteGeneratedAudio: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Read any `aipg-media://` file back as base64 (path-validated by the scheme root). */
  readAipgMediaAsBase64: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as { success: true; data: string } | { success: false; error: string },
  },

  // ── Speech servers: STT/TTS sub-servers inside the OpenVINO backend ──

  /** Start the OpenVINO whisper (STT) sub-server for a model. */
  startTranscriptionServer: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /**
   * Apply a Session's device to a speech server, by the settings bag's device
   * key: a running server on another device is bounced; the pick also sticks
   * for the next launch. Keys: `whisper-backend`, `qwen3-tts-backend`,
   * `openvino-backend` (kokoro speech), `openvino-backend:stt` (whisper STT).
   */
  applySessionDevice: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, DeviceChoice | undefined],
    result: null as unknown as IpcMutationResult,
  },
  /** Stop the whisper (STT) sub-server. */
  stopTranscriptionServer: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** The whisper (STT) sub-server's URL, when it is running. */
  getTranscriptionServerUrl: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ url: string }>,
  },
  /** Start the OpenVINO speech (TTS) sub-server for a model. */
  startSpeechServer: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** Stop the speech (TTS) sub-server. */
  stopSpeechServer: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** The speech (TTS) sub-server's URL, when it is running. */
  getSpeechServerUrl: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ url: string }>,
  },
  /** Proxy one `/audio/speech` POST through main, dodging the renderer's CORS. */
  synthesizeSpeech: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [SpeechSynthesisRequest],
    result: null as unknown as
      { success: true; dataBase64: string; mediaType: string } | { success: false; error: string },
  },
  /** Start (or confirm) the OVMS image-gen server and answer its URL. */
  ensureOvmsImageReady: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, boolean?, string?],
    result: null as unknown as IpcOkWith<{ url: string }>,
  },
  /** Stop the OpenVINO backend's chat sub-servers. */
  stopOvmsChatServers: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** The OVMS image-gen server's URL, when it is running. */
  getOvmsImageServerUrl: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ url: string }>,
  },

  // ── Window chrome, dialogs, one-way sends and raw pushes (batch 8 flats) ──

  /** The main window's current size plus the chat content height budget. */
  getWinSize: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { width: number; height: number; maxChatContentHeight: number },
  },
  /** Resize the main window, keeping its bottom edge anchored. */
  setWinSize: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [number, number],
    result: null as unknown as void,
  },
  /** Bump the main window's zoom level one step in. */
  zoomIn: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Bump the main window's zoom level one step out. */
  zoomOut: {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** The OS open-file/folder dialog over the caller's window. */
  showOpenDialog: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [OpenDialogOptions],
    result: null as unknown as OpenDialogResult,
  },
  /** The OS save dialog; resolves undefined when the dialog itself errors out. */
  showSaveDialog: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [SaveDialogOptions],
    result: null as unknown as SaveDialogResult | undefined,
  },
  /** Save a copy of a media URL's file where the user picks; cancelling is not a failure. */
  saveMediaCopy: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcMutationResult,
  },
  /** The OS message box over the caller's window; `response` is the button index. */
  showMessageBox: {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [MessageBoxOptions],
    result: null as unknown as MessageBoxResult,
  },
  /** Start an OS drag of a generated file (history rows, image results). */
  ondragstart: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string],
    member: 'startDrag' as const,
  },
  /** Detach the main window's DevTools window. */
  openDevTools: {
    kind: 'send',
    owner: 'main',
    args: [] as const,
  },
  /** Flip the Pi harness's verbose agent log switch. */
  setVerboseAgentLogging: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [boolean],
  },
  /** Open an external URL in the OS browser. */
  openUrl: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string],
  },
  /** Minimize the main window. */
  miniWindow: {
    kind: 'send',
    owner: 'main',
    args: [] as const,
  },
  /** Save a generated image to a file the user picks in a save dialog. */
  saveImage: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string],
  },
  /** Open a generated image in its own viewer window. */
  openImageWin: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string, string, number, number],
  },
  /** Open a media URL's file with the OS default image viewer. */
  openImageWithSystem: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string],
  },
  /** Reveal a media URL's file in the OS file manager. */
  openImageInFolder: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string],
  },
  /** Enter or leave full screen on the main window. */
  setFullScreen: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [boolean],
  },
  /** Forward one serialized Laminar telemetry event to main's tracing half. */
  laminarTelemetryEvent: {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
  },
  /** The In-flight Work only the window knows (Agent Runs, Trial Runs); replaces the last report. */
  'lifecycle:reportWork': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [InFlightWorkItem[]],
    flat: true as const,
    member: 'reportInFlightWork' as const,
  },
  /** Components only the window knows are in use (speech turns, model downloads); replaces the last report. */
  'lifecycle:reportComponentHolds': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [HeldComponent[]],
    flat: true as const,
    member: 'reportComponentHolds' as const,
  },
  /** The in-app close button: main's close coordinator decides whether to quit or ask. */
  'lifecycle:requestClose': {
    kind: 'send',
    owner: 'main',
    args: [] as const,
    flat: true as const,
    member: 'requestAppClose' as const,
  },
  /** Relaunch the app through the close coordinator; Keep open on its question cancels it. */
  'lifecycle:restart': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Open the machine-level settings file in the OS default application; never creates it. */
  'lifecycle:openSettingsFile': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Main asks the window whether to quit while In-flight Work runs. */
  'lifecycle:askClose': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as CloseAskPayload,
  },
  /** The open close question's refreshed In-flight Work; it stays open even when empty. */
  'lifecycle:closeQuestionChanged': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as CloseAskPayload,
  },
  /** `true` while the close question is open: no Schedule starts a Task Run. */
  'lifecycle:holdSchedules': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as boolean,
  },
  /** The window's close bridge is listening; a reloaded window gets the open close question again. */
  'lifecycle:bridgeReady': {
    kind: 'send',
    owner: 'main',
    args: [] as const,
  },
  /** The user's answer to `lifecycle:askClose`, keyed by requestId. */
  'lifecycle:answerClose': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [CloseAnswerPayload],
  },
  /** The primary display's new work-area size, right after it changed. */
  'display-metrics-changed': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as { width: number; height: number },
    raw: true as const,
    member: 'screenChange' as const,
  },
  /** A mirrored log line for the renderer's debug console. */
  debugLog: {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as {
      level: 'error' | 'warn' | 'info'
      source: string
      message: string
    },
    raw: true as const,
  },
  /** Install/update progress for the setup wizard's progress list. */
  serviceSetUpProgress: {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as SetupProgress,
    raw: true as const,
  },
  /** One GPU/host memory sample, pushed on the sampler's tick. */
  computeMetricsUpdate: {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as ComputeSnapshot,
    raw: true as const,
    member: 'onComputeMetricsUpdate' as const,
  },
  /** A toast a backend wants shown (ComfyUI setup errors and friends). */
  'show-toast': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as { type: string; message: string },
    raw: true as const,
    member: 'onShowToast' as const,
  },

  // ── ComfyUI tooling, screenshots, safeStorage, cloud-provider keys (batch 9) ──

  /** Whether the bundled git binary (win32) or the system git is available. */
  'comfyui:isGitInstalled': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as boolean,
  },
  /** Whether the ComfyUI install root exists; rejects when the service is unknown. */
  'comfyui:isComfyUIInstalled': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as boolean,
  },
  /** The commit checked out in a repo dir; undefined when git cannot resolve it. */
  'comfyui:getGitRef': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as string | undefined,
  },
  /** Whether a Python package is installed in the ComfyUI venv. */
  'comfyui:isPackageInstalled': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as boolean,
  },
  /** Install a Python package into the ComfyUI venv via uv; rejects on failure. */
  'comfyui:installPypiPackage': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as void,
  },
  /** Whether a custom-node repo is present under custom_nodes/. */
  'comfyui:isCustomNodeInstalled': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ComfyUICustomNodeRepoId],
    result: null as unknown as boolean,
  },
  /** Clone a custom node, check out its ref, install its requirements; false on failure. */
  'comfyui:downloadCustomNode': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ComfyUICustomNodeRepoId],
    result: null as unknown as boolean,
  },
  /** Remove a custom node's folder; false when it was never installed. */
  'comfyui:uninstallCustomNode': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ComfyUICustomNodeRepoId],
    result: null as unknown as boolean,
  },
  /** Names of the folders under custom_nodes/; [] when the directory is absent. */
  'comfyui:listInstalledCustomNodes': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string[],
  },
  /** Open ComfyUI in the OS browser via the loopback launch token. */
  'comfyui:openInBrowser': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /**
   * Open the Hermes Agent dashboard in the OS browser, starting it on first use; on the given
   * Harness Session's chat when Hermes has it. Its progress is the `hermes-dashboard` kernel event.
   */
  'hermes:openDashboard': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [harnessSessionId?: string],
    result: null as unknown as HermesOpenDashboardResult,
  },
  /**
   * The open Hermes Session's model, which serves the dashboard's own chats between AIPG turns
   * and is what the dashboard shows; null when no Hermes Session is open.
   */
  'hermes:setIdleTarget': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [HermesIdleTargetRequest | null],
    result: null as unknown as IpcOk,
  },
  /** Capturable desktop windows with thumbnails, for the settings window picker. */
  'screenshot:listWindows': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ScreenshotWindowSource[],
  },
  /** Capture one window as a PNG data URI; rejects when it is gone or hidden. */
  'screenshot:captureWindow': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ScreenshotWindow],
    result: null as unknown as string,
  },
  /** OS screen-capture permission state plus the platform that decided it. */
  'screenshot:getPermissionStatus': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as {
      platform: NodeJS.Platform
      status: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
    },
  },
  /** Open the OS screen-capture privacy settings page (no-op off macOS). */
  'screenshot:openPermissionSettings': {
    kind: 'send',
    owner: 'main',
    args: [] as const,
  },
  /** Whether the OS keyring can encrypt secrets on this machine. */
  'safeStorage:isEncryptionAvailable': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as boolean,
  },
  /** Leave Demo Mode; the renderer reloads after success. */
  'demoMode:leave': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Enter Demo Mode; the renderer reloads after success. */
  'demoMode:enter': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Save the Setup Wizard's Demo Mode settings; refused while Demo Mode is active. */
  'demoMode:save': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [DemoConfigUpdate],
    result: null as unknown as DemoConfigSaveResult,
  },
  /** Every installed preset, unfiltered by the Shared Use policy, for the setup page's list. */
  'demoMode:listPresets': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as SharedUsePresetEntry[],
  },
  /** Restart the app so a newly enabled Demo Mode starts as on any Demo Mode launch. */
  'demoMode:restart': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Opt into obfuscated-on-disk secrets where no OS keyring is available. */
  'safeStorage:enablePlainTextEncryption': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Store one provider's API key encrypted at rest; an empty key clears it. */
  'cloudProvider:saveKey': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string],
    result: null as unknown as IpcMutationResult,
  },
  /** One provider's decrypted API key, or null when none is stored. */
  'cloudProvider:getKey': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as string | null,
  },
  /** Remove one provider's stored key file. */
  'cloudProvider:deleteKey': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as IpcOk,
  },
  /**
   * `GET {base}/v1/models` from main. The stored key is attached there.
   * A failed fetch keeps the provider status and body for the setup page.
   */
  'cloudProvider:listModels': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, string],
    result: null as unknown as CloudModelListResult,
  },

  // ── MCP registry and game library (batch 9b) ──

  /** Every configured MCP server, read from the mcp.json config. */
  'mcp:listServers': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as McpServerInfo[],
  },
  /** Start one MCP server; answers its status once the start settles. */
  'mcp:startServer': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as McpStatus,
  },
  /** Stop one MCP server and answer its status. */
  'mcp:stopServer': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as McpStatus,
  },
  /** One MCP server's current connection status. */
  'mcp:getServerStatus': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as McpStatus,
  },
  /** The tools one running MCP server exposes. */
  'mcp:listServerTools': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as McpToolInfo[],
  },
  /** Call one tool on a running MCP server; content comes back verbatim. */
  'mcp:invokeServerTool': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, string, Record<string, unknown>],
    result: null as unknown as McpToolCallResult,
  },
  /** Open the mcp.json config file with the OS default editor. */
  'mcp:openConfig': {
    kind: 'send',
    owner: 'main',
    args: [] as const,
  },
  /** Reveal the mcp.json config file in the OS file manager. */
  'mcp:openConfigInFolder': {
    kind: 'send',
    owner: 'main',
    args: [] as const,
  },
  /** Stop every MCP server and re-read mcp.json; answers the fresh server list. */
  'mcp:reloadConfig': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as McpServerInfo[],
  },
  /** Add a server to mcp.json; rejects when the id already exists. */
  'mcp:addServer': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, McpServerConfig],
    result: null as unknown as void,
  },
  /** One server's mcp.json entry; rejects when the id is unknown. */
  'mcp:getServerConfig': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as McpServerConfig,
  },
  /** Stop a server, then replace its mcp.json entry. */
  'mcp:updateServer': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, McpServerConfig],
    result: null as unknown as void,
  },
  /** Stop and delete a server; auto-detected ids are dismissed so they stay gone. */
  'mcp:removeServer': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as void,
  },
  /** Every game in the library, most recently worked on first. */
  'games:list': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as GameLibraryEntry[],
  },
  /** The game a folder holds, or null when it is not a game folder. */
  'games:read': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as GameLibraryEntry | null,
  },
  /** Mint a folder for a new game (scaffolded unless told otherwise). */
  'games:create': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [
      string?,
      { scaffold?: boolean; backend?: string; startingModel?: string; initialPrompt?: string }?,
    ],
    result: null as unknown as GameLibraryEntry,
  },
  /** Flip a game's `published` flag and regenerate the arcade page. */
  'games:publish': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, { name?: string; description?: string }],
    result: null as unknown as { success: true; game: GameLibraryEntry } | IpcFail,
  },
  /** Open a game's own folder, or the library root when none is given. */
  'games:openFolder': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string?],
    result: null as unknown as void,
  },
  /** Open a game's entry file in the OS browser; a game is the user's to keep. */
  'games:play': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as { success: true } | IpcFail,
  },
  /** Regenerate the arcade gallery and open it in the OS browser. */
  'games:openArcade': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as { success: true; path: string } | IpcFail,
  },
  /** Everything the arcade page could list; samples only on an Acer machine. */
  'games:arcadeCatalog': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ArcadeCatalogEntry[],
  },
  /** Show or hide one catalog row on the arcade page. */
  'games:setArcadeShown': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [{ kind: 'user' | 'sample'; id: string; shown: boolean }],
    result: null as unknown as { success: true } | IpcFail,
  },

  // ── Agent web browser (batch 9c): a hidden BrowserWindow the chat LLM drives ──

  /** Navigate to a URL and answer the new page's snapshot; rejects on bad URLs. */
  'webBrowser:navigate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string],
    result: null as unknown as WebPageSnapshot,
  },
  /** Re-read the current page's visible text and salient links. */
  'webBrowser:readPage': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as WebPageSnapshot,
  },
  /** DuckDuckGo HTML search; answers the query and its parsed results. */
  'webBrowser:search': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [string, number?],
    result: null as unknown as WebSearchResults,
  },
  /** Click / scroll / back; answers the page snapshot after the interaction. */
  'webBrowser:interact': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [WebBrowserInteraction],
    result: null as unknown as WebPageSnapshot,
  },
  /** Capture the page as a base64 PNG. */
  'webBrowser:screenshot': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as string,
  },
  /** Show the browser window; answers its state. */
  'webBrowser:show': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as WebBrowserState,
  },
  /** Hide the browser window (background browsing continues). */
  'webBrowser:hide': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as WebBrowserState,
  },
  /** Close the browser window; answers its state. */
  'webBrowser:close': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as WebBrowserState,
  },
  /** The browser window's open / visible / url / title state. */
  'webBrowser:getState': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as WebBrowserState,
  },
  /** The raw push of the browser state after every change (no unsubscribe). */
  'webBrowser:stateChanged': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as WebBrowserState,
    raw: true as const,
  },

  // ── Channels in the kernel: one dispatcher, every window a view of it ──

  /** Whether Channels run: the switch, each Channel's setup, and which are fielding traffic. */
  'channelHost:getState': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as ChannelsState,
  },
  /** The title-bar switch. */
  'channelHost:setMaster': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [boolean],
    result: null as unknown as IpcMutationResult,
  },
  /** Turns one verified Channel on or off. */
  'channelHost:setEnabled': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind, boolean],
    result: null as unknown as IpcMutationResult,
  },
  /** Marks a Channel's saved credentials tested; it starts running (switch permitting). */
  'channelHost:setVerified': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as IpcMutationResult,
  },
  /** Saves a Channel's config; changed credentials need testing again. */
  'channelHost:saveConfig': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind, Record<string, string>],
    result: null as unknown as IpcMutationResult,
  },
  /** Forgets a Channel's config and setup. */
  'channelHost:clearConfig': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as IpcMutationResult,
  },
  /** The window's legacy switch and prefs, applied only where main has none. */
  'channelHost:migrate': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelsLegacyState],
    result: null as unknown as void,
  },
  /** Points a Channel at a Session, or at none. */
  'channelHost:setChannelSession': {
    kind: 'invoke',
    owner: 'main',
    args: [] as unknown as readonly [ChannelKind, string | null],
    result: null as unknown as void,
  },
  /** Main asks the window holding Agent Mode to reach a Session for a Channel. */
  'channelHost:portAsk': {
    kind: 'push',
    owner: 'main',
    payload: null as unknown as ChannelPortAsk,
  },
  /** The window's answer, with a fresh mirror of what the router reads. */
  'channelHost:portAnswer': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [ChannelPortAnswer],
  },
  /** The window's mirror, whenever it changes. */
  'channelHost:portState': {
    kind: 'send',
    owner: 'main',
    args: [] as unknown as readonly [ChannelPortState],
  },

  // ── LAN chat and Channel dispatch (batch 9c) ──
  // The `channel:*` channels pre-date the `ns:` convention, so their dotted
  // `member` overrides place them inside the channels bridge group. The
  // channel handlers are registered by the Channels backend service (service-gated).

  /** Addresses the LAN chat page is reachable at (loopback only unless LAN is on). */
  'channels:localWeb:getUrls': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [number, boolean],
    result: null as unknown as string[],
  },
  /** Save one channel's config blob (secrets encrypted at rest by main). */
  'channel:saveConfig': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind, Record<string, string>],
    result: null as unknown as IpcMutationResult,
    member: 'channels.saveConfig' as const,
  },
  /** One channel's decrypted config, or null when none is saved. */
  'channel:loadConfig': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as Record<string, string> | null,
    member: 'channels.loadConfig' as const,
  },
  /** Delete one channel's saved config file. */
  'channel:clearConfig': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as void,
    member: 'channels.clearConfig' as const,
  },
  /** Persist the verified/enabled setup flags without touching credentials. */
  'channel:savePrefs': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind, { verified?: boolean; enabled?: boolean }],
    result: null as unknown as IpcMutationResult,
    member: 'channels.savePrefs' as const,
  },
  /** One channel's persisted setup flags, or null when none saved. */
  'channel:loadPrefs': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as { verified: boolean; enabled: boolean } | null,
    member: 'channels.loadPrefs' as const,
  },
  /** Verify saved credentials with the platform from main (Telegram/Slack/LAN). */
  'channel:test': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as IpcMutationResult,
    member: 'channels.test' as const,
  },
  /** Inject credentials into the running backend so its channel bot starts. */
  'channel:inject': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind, Record<string, string | undefined>],
    result: null as unknown as { status: string; error?: string },
    member: 'channels.inject' as const,
  },
  /** Detect the chat id from a freshly pasted credential (saved config as fallback). */
  'channel:detectIdentity': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind, Record<string, string | undefined>],
    result: null as unknown as { identity: string } | { error: string },
    member: 'channels.detectIdentity' as const,
  },
  /** Re-run identity detection from the saved config. */
  'channel:detectIdentityFromSaved': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as { identity: string } | { error: string },
    member: 'channels.detectIdentityFromSaved' as const,
  },
  /** Drain one channel's inbound message queue (empty when not running). */
  'channel:poll': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as ChannelInboundMessage[],
    member: 'channels.poll' as const,
  },
  /** Push any pending outbound messages through the backend. */
  'channel:flushPending': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [ChannelKind],
    result: null as unknown as void,
    member: 'channels.flushPending' as const,
  },
  /** Send one channel-native action to the platform via the Python backend. */
  'channel:send': {
    kind: 'invoke',
    owner: 'channels',
    args: [] as unknown as readonly [
      ChannelKind,
      (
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
        | 'post'
      ),
      Record<string, unknown>,
    ],
    result: null as unknown as IpcOkWith<{
      ts?: string
      channel?: string
      messageId?: number
    }>,
    member: 'channels.send' as const,
  },

  // ── Kernel stream (infra) — the event push itself stays hand-wired ──

  /** Hydration snapshot for a (re)connecting renderer: services, live turns, activities. */
  'kernel:getSnapshot': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as KernelSnapshot,
    // The member stays top-level under its established name — the natural
    // derivation would be a `getSnapshot` leaf, but every renderer projection
    // already calls `electronAPI.getKernelSnapshot()`.
    flat: true as const,
    member: 'getKernelSnapshot' as const,
  },

  // ── Remote kernel (thin client ↔ workstation over the LAN) ──

  /** This launch's remote-kernel mode, the saved config, and the live connection. */
  'remoteKernel:getStatus': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as RemoteKernelStatus,
  },
  /** Save the mode and host port; applies on the next start. */
  'remoteKernel:saveConfig': {
    kind: 'invoke',
    owner: 'main',
    args: [null as unknown as RemoteKernelConfigUpdate] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Workstation: open a two-minute pairing window and return its 4-digit code. */
  'remoteKernel:openPairing': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcOkWith<{ pairing: PairingWindowInfo }>,
  },
  /** Workstation: end the pairing window early. */
  'remoteKernel:closePairing': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as void,
  },
  /** Workstation: the paired devices, without their token hashes. */
  'remoteKernel:listDevices': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as PairedDeviceInfo[],
  },
  /** Workstation: forget a device and end its connection. */
  'remoteKernel:revokeDevice': {
    kind: 'invoke',
    owner: 'main',
    args: [null as unknown as string] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Workstation: new certificate, no paired devices; every client pairs again. */
  'remoteKernel:resetPairing': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
  /** Thin client: browse mDNS for workstations for a few seconds. */
  'remoteKernel:discover': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcDataResult<DiscoveredHost[]>,
  },
  /** Thin client: pair with a workstation using the code it shows (SPAKE2; the code stays local). */
  'remoteKernel:pair': {
    kind: 'invoke',
    owner: 'main',
    args: [null as unknown as RemoteKernelPairRequest] as const,
    result: null as unknown as IpcOkWith<{ hostname: string }>,
  },
  /** Thin client: drop the paired workstation, its pinned certificate and token. */
  'remoteKernel:forgetHost': {
    kind: 'invoke',
    owner: 'main',
    args: [] as const,
    result: null as unknown as IpcMutationResult,
  },
} satisfies Record<string, IpcRow>

export type ChannelManifest = typeof CHANNELS
export type ChannelName = keyof ChannelManifest

export type InvokeChannelName = {
  [K in ChannelName]: ChannelManifest[K]['kind'] extends 'invoke' ? K : never
}[ChannelName]
export type SendChannelName = {
  [K in ChannelName]: ChannelManifest[K]['kind'] extends 'send' ? K : never
}[ChannelName]
export type PushChannelName = {
  [K in ChannelName]: ChannelManifest[K]['kind'] extends 'push' ? K : never
}[ChannelName]
/** Push channels whose renderer listener returns no unsubscribe (raw `ipcRenderer.on`). */
export type RawPushChannelName = {
  [K in ChannelName]: ChannelManifest[K] extends PushRow & { raw: true } ? K : never
}[ChannelName]

export type ChannelArgs<N extends ChannelName> = ChannelManifest[N] extends {
  args: infer A extends readonly unknown[]
}
  ? A
  : never
export type ChannelResult<N extends ChannelName> = ChannelManifest[N] extends { result: infer R }
  ? R
  : never
export type PushPayload<N extends ChannelName> = ChannelManifest[N] extends { payload: infer P }
  ? P
  : never

export type BridgeMemberFor<N extends ChannelName> =
  ChannelManifest[N] extends InvokeRow<infer A, infer R>
    ? (...args: A) => Promise<R>
    : ChannelManifest[N] extends SendRow<infer A>
      ? (...args: A) => void
      : ChannelManifest[N] extends PushRow<infer P> & { raw: true }
        ? (callback: (payload: P) => void) => void
        : ChannelManifest[N] extends PushRow<infer P>
          ? (callback: (payload: P) => void) => () => void
          : never

type ChannelLeaf<S extends string> = S extends `${string}:${infer Leaf}` ? ChannelLeaf<Leaf> : S

// A channel's bridge member lives at a path of segments. The natural path is
// the channel's own namespace segments plus its member name; a row overrides
// the placement with a dotted `member` ('channels.send' — the whole
// path) or `flat: true` (a namespaced channel whose member sits at the top
// level, like `lifecycle:reportWork`).

/** Split a dotted member path into its segments. */
type SplitDots<S extends string> = S extends `${infer Head}.${infer Rest}`
  ? [Head, ...SplitDots<Rest>]
  : [S]

/** The channel's namespace segments — everything before the last `:`. */
type ParentSegments<S extends string> = S extends `${infer Head}:${infer Rest}`
  ? Rest extends `${string}:${string}`
    ? [Head, ...ParentSegments<Rest>]
    : [Head]
  : []

type BridgeLeafName<N extends ChannelName> = ChannelManifest[N] extends PushRow
  ? `on${Capitalize<ChannelLeaf<N>>}`
  : ChannelLeaf<N>

/** Where a channel's bridge member lives, as a path of segments. */
type BridgePath<N extends ChannelName> = ChannelManifest[N] extends {
  member: infer M extends string
}
  ? M extends `${string}.${string}`
    ? SplitDots<M>
    : ChannelManifest[N] extends { flat: true }
      ? [M]
      : [...ParentSegments<N>, M]
  : ChannelManifest[N] extends { flat: true }
    ? [BridgeLeafName<N>]
    : [...ParentSegments<N>, BridgeLeafName<N>]

/** Members whose bridge path is exactly the prefix plus one segment. */
type BridgeLeavesAt<Prefix extends readonly string[]> = {
  [
    K in ChannelName as BridgePath<K> extends readonly [...Prefix, infer Leaf extends string]
      ? Leaf
      : never
  ]: BridgeMemberFor<K>
}

/** Segments that continue a group path below the prefix (a channel lives deeper). */
type BridgeSubPrefixes<Prefix extends readonly string[]> = keyof {
  [
    K in ChannelName as BridgePath<K> extends readonly [
      ...Prefix,
      infer Seg extends string,
      string,
      ...(readonly string[]),
    ]
      ? Seg
      : never
  ]: never
}

type BridgeGroupAt<Prefix extends readonly string[]> = BridgeLeavesAt<Prefix> & {
  [Seg in BridgeSubPrefixes<Prefix>]: BridgeGroupAt<[...Prefix, Seg]>
}

export type NamespaceBridge<NS extends string> = BridgeGroupAt<[NS]>

/** Top-level groups: first segments of any multi-segment bridge path. */
type BridgeTopGroups = keyof {
  [
    K in ChannelName as BridgePath<K> extends readonly [
      infer Group extends string,
      string,
      ...(readonly string[]),
    ]
      ? Group
      : never
  ]: never
}

/**
 * Bridge members with no manifest row — the manifest's escape hatch. `getFilePath`
 * is a webUtils call, not IPC; `onKernelEvent` is the one documented infra
 * exception (ADR-0001): the kernel event stream stays hand-wired (raw
 * `webContents.send` in `kernelBus.ts`, raw `listen` in preload), so it has no
 * row and no typed registration — see `ipcChannelRegistration.test.ts`'s allowlist.
 */
export type IpcExtraBridgeMembers = {
  getFilePath: (file: File) => string
  onKernelEvent: (callback: (event: KernelEvent) => void) => () => void
}

export type ElectronApi = {
  [
    K in ChannelName as BridgePath<K> extends readonly [infer Leaf extends string] ? Leaf : never
  ]: BridgeMemberFor<K>
} & {
  [Group in BridgeTopGroups]: BridgeGroupAt<[Group]>
} & IpcExtraBridgeMembers
