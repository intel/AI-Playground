// Type declarations for the WebUI project

declare type BackendServiceName =
  | 'ai-backend'
  | 'comfyui-backend'
  | 'llamacpp-backend'
  | 'openvino-backend'
  | 'home-agent-backend'
  | 'qwen3-tts-backend'
  | 'whisper-backend'
  | 'hermes-backend'

// Declare BackendStatus type
declare type BackendStatus =
  | 'notInstalled'
  | 'installing'
  | 'installationFailed'
  | 'notYetStarted'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'uninitializedStatus'

// Declare SetupProgress type
declare interface SetupProgress {
  serviceName: string
  step: string
  status: 'executing' | 'success' | 'failed'
  debugMessage: string
  errorDetails?: {
    command?: string
    exitCode?: number
    stdout?: string
    stderr?: string
    timestamp?: string
    duration?: number
    pipFreezeOutput?: string
    hint?: string
  }
}

declare interface InferenceDevice {
  id: string
  name: string
  selected: boolean
  /** Stable vendor UUID when the backend can supply one; used to re-identify a
   *  device across driver/enumeration changes. undefined/null when unavailable. */
  uuid?: string | null
}

declare interface ErrorDetails {
  command?: string
  exitCode?: number
  stdout?: string
  stderr?: string
  timestamp?: string
  duration?: number
  pipFreezeOutput?: string
  hint?: string
}

// Declare ApiServiceInformation type
declare interface ApiServiceInformation {
  serviceName: string
  status: BackendStatus
  baseUrl: string
  port: number
  isSetUp: boolean
  isRequired: boolean
  devices: InferenceDevice[]
  llamaCppSsdOffloadConfigPath?: string
  sttDevices?: InferenceDevice[]
  ttsDevices?: InferenceDevice[]
  errorDetails: ErrorDetails | null
  installedVersion?: { version: string; releaseTag?: string }
  /** Populated by llamacpp-backend: GGUF tree under llama-cpp/ */
  llamaCppStandardArtifactReady?: boolean
  llamaCppPhisonArtifactReady?: boolean
  llamaCppStandardInstalledVersion?: { version: string; releaseTag?: string }
  llamaCppPhisonInstalledVersion?: { version: string; releaseTag?: string }
  comfyUiInstalledVariant?: 'xpu' | 'cuda' | 'cpu'
  /** OpenVINO LLM was launched with `--draft_model_path`. Absent means not armed. */
  ovmsMtpArmed?: boolean
  /** OpenVINO repo whose snapshot is missing `openvino_mtp_model.xml`. */
  ovmsMtpStaleModel?: string
}

// ComfyUICustomNodeRepoId moved to src/types/comfyuiIpc.ts (channel manifest);
// electron-side code imports it from adapters/backends/comfyuiTools or the
// src/types module directly.
