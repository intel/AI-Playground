import { exec, execFile, type ChildProcess } from 'node:child_process'
import { createServer as createTcpServer } from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import * as filesystem from 'fs-extra'
import { app, type BrowserWindow } from 'electron'
import { appLoggerInstance } from '../../observability/logger.ts'
import { packagedResourcesRoot } from '../../kernel/aipgRoot.ts'
import { createEnhancedErrorDetails, type ApiService, type ErrorDetails } from './service.ts'
import { emitServiceUpdate } from '../../kernel/kernelBus.ts'
import { createApplicationControlWatch } from './applicationControl.ts'
import { fetchInstallArtifact } from '../install/fetchInstallArtifact.ts'
import { splitParameterString } from '@/lib/parameterString'
import {
  spawnBackend,
  terminateProcessTree,
  waitForServerReadyOrThrow,
  type ProcessSignature,
} from '../install/processLifecycle.ts'
import {
  vulkanDeviceSelectorEnv,
  withSelectedDevice,
  linuxHasVulkanLoader,
} from '../hardware/deviceDetection.ts'
import { resolveDefaultDevice } from '../hardware/defaultDeviceSelection.ts'
import type { LocalSettings } from '../../kernel/localSettings.ts'
import type { DeviceChoice } from '@/types/chatIpc'
import { resolveSessionDevice } from '@/lib/deviceChoice'
import getPort, { portNumbers } from 'get-port'
import { binary, extract, restoreTreeWritePermissions } from '../install/tools.ts'
import { runElevatedBatch } from '../install/elevatedBatch.ts'
import * as llamaCppPhison from './llamaCppPhison.ts'
import type { LlamaCppBuildVariant } from './llamaCppPhison.ts'
import { mmprojPathFor } from '../vram/llamaCppVramInputs.ts'
import { backendModelDir } from '../../kernel/pathsManager.ts'

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

// Flash attention defaults to `on`: with it off, attention materializes a full
// seq×seq softmax buffer, and that single large Vulkan dispatch trips Intel Arc
// (Battlemage/B-series) drivers into a device-lost/TDR reset mid-decode. The
// tiled FA kernel keeps dispatches small and is the stable path on modern Arc
// Vulkan builds. Users can still override to `-fa off` in backend settings.
//
// --cache-ram 16384: raise the host-RAM prompt cache (default 8 GiB) so a
// large parked context — e.g. the parent conversation's KV state while a
// nested tool agent or Agent Mode subrequest runs on another slot — survives
// the switch and is restored instead of re-prefilled (idle-slot saving is on
// by default and depends on this cache).
export const LLAMACPP_DEFAULT_PARAMETERS =
  '--gpu-layers 999 --log-prefix --jinja --load-mode none -fa on --cache-ram 16384'

// llama.cpp v1.1 folded these into `--load-mode` and rejects them, but a saved parameter string
// can still carry them. The ssd-offload build is an older fork that still takes them.
const REMOVED_LOAD_FLAGS: Record<string, string> = {
  '--no-mmap': 'none',
  '--mmap': 'mmap',
  '--mlock': 'mlock',
}

export function withLoadModeParameters(parameters: string[]): string[] {
  return parameters.flatMap((arg) =>
    arg in REMOVED_LOAD_FLAGS ? ['--load-mode', REMOVED_LOAD_FLAGS[arg]] : [arg],
  )
}

/**
 * llama-server does not list the CPU, so the app offers it itself. Selecting it
 * is what lets a user route inference to the CPU.
 */
export const LLAMACPP_CPU_DEVICE_ID = 'cpu'
const LLAMACPP_CPU_DEVICE = { id: LLAMACPP_CPU_DEVICE_ID, name: 'CPU' }

type DeviceRef = Pick<InferenceDevice, 'id' | 'name'>

function isCpuDevice(device: DeviceRef | undefined): boolean {
  if (!device) return false
  return device.id.toLowerCase() === LLAMACPP_CPU_DEVICE_ID || device.name.toUpperCase() === 'CPU'
}

/** Add the CPU to a detected list, or make a build's own CPU entry use our stable id. */
export function withCpuDevice(devices: DeviceRef[]): DeviceRef[] {
  const cpu = devices.find(isCpuDevice)
  if (cpu) {
    return cpu.id === LLAMACPP_CPU_DEVICE_ID
      ? devices
      : devices.map((device) =>
          device === cpu ? { ...device, id: LLAMACPP_CPU_DEVICE_ID } : device,
        )
  }
  if (devices.length === 0) {
    return [{ id: '0', name: 'Auto select device' }, LLAMACPP_CPU_DEVICE]
  }
  return [...devices, LLAMACPP_CPU_DEVICE]
}

// `--n-gpu-layers` is llama.cpp's old spelling of `-ngl` / `--gpu-layers`.
const GPU_LAYER_FLAGS = new Set(['--gpu-layers', '-ngl', '--n-gpu-layers'])

/**
 * Pin llama-server to the CPU when the CPU device is selected. Existing offload
 * flags are replaced, not shadowed, so the result does not depend on how a
 * duplicate flag is parsed.
 */
export function withCpuDeviceParameters(
  parameters: string[],
  device: DeviceRef | undefined,
): string[] {
  if (!isCpuDevice(device)) return parameters
  const out: string[] = []
  for (let i = 0; i < parameters.length; i++) {
    const arg = parameters[i]
    if (GPU_LAYER_FLAGS.has(arg)) {
      i++
      continue
    }
    if (arg.includes('=') && GPU_LAYER_FLAGS.has(arg.split('=')[0])) continue
    out.push(arg)
  }
  return [...out, '--gpu-layers', '0']
}

const platformExtension = process.platform === 'win32' ? 'zip' : 'tar.gz'

// How much of a model server's console output is kept for the error message it
// gets if it dies during startup. The whole output goes to the app log either
// way; this is only what is short enough to put in front of the user.
const SERVER_OUTPUT_TAIL_LINES = 12

// llama-server's log level, as it appears with `--log-prefix`:
//
//   0.00.036.445 I system_info: n_threads = 16 ...
//   0.00.728.001 D create_tensor: loading tensor blk.39.ffn_down_shexp.weight
//
// The letter follows the timestamp rather than opening the line, which is why
// matching on a leading `I `/`W `/`E ` never selected anything and silently
// discarded every line a model server ever wrote. The timestamp is optional
// here: without `--log-prefix` there is no timestamp and no level either, and
// those lines still have to be recognised as ordinary output rather than
// dropped.
export const SERVER_LOG_LEVEL_PATTERN = /^(?:[\d.:]+\s+)?([IWED])\s/

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * Sanitize the user-supplied LlamaCPP parameter string from settings so a
 * malicious or accidental value cannot widen the attack surface:
 *
 * - drop any `--host <addr>` / `--host=<addr>` whose address is not a loopback
 *   host (`127.0.0.1`, `localhost`, `::1`),
 * - drop any bare `--host` (which would consume the next token as the host),
 * - drop any flag value of `0.0.0.0`.
 *
 * The caller is expected to also append a trailing `--host 127.0.0.1` so even
 * a future llama-server default change cannot expose the port.
 */
/**
 * The build number in `llama-server --version` output, as the `b<number>` tag
 * releases are named after — that tag is what the app pins, downloads and
 * compares against, so anything else is not a version we can act on.
 *
 * Two spellings exist in the wild: builds up to ~b9800 printed
 * `version: 9590 (d2462f8f7)`, newer ones print a semver-ish string and put the
 * build number in the parenthesis: `version: 0.1.1-dev (build 10472, commit
 * 60eeeb608)`. Reading the new form first keeps the leading `0` of the semver
 * from being mistaken for a build number.
 */
export function parseLlamaCppBuildNumber(versionOutput: string): string | undefined {
  const build =
    versionOutput.match(/\(\s*build\s+(\d+)/)?.[1] ??
    versionOutput.match(/version:\s*(\d+)\s*\(/)?.[1]
  return build ? `b${build}` : undefined
}

export { splitParameterString } from '@/lib/parameterString'

export function sanitizeUserLlamaCppParameters(
  raw: string,
  warn?: (msg: string) => void,
): string[] {
  const tokens = splitParameterString(raw)
  const out: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.startsWith('--host=')) {
      const value = t.slice('--host='.length)
      if (!LOOPBACK_HOSTS.has(value)) {
        warn?.(`Refusing user-supplied --host=${value}; only loopback addresses are allowed`)
        continue
      }
      out.push(t)
      continue
    }
    if (t === '--host') {
      const value = tokens[i + 1]
      if (value === undefined || value.startsWith('--')) {
        warn?.('Refusing bare --host; only loopback addresses are allowed')
        continue
      }
      if (!LOOPBACK_HOSTS.has(value)) {
        warn?.(`Refusing user-supplied --host ${value}; only loopback addresses are allowed`)
        i++
        continue
      }
      out.push(t, value)
      i++
      continue
    }
    if (t === '0.0.0.0' || t === '--host=0.0.0.0') {
      warn?.(`Refusing user-supplied non-loopback bind value: ${t}`)
      continue
    }
    out.push(t)
  }
  return out
}

/**
 * The LLM server's command line.
 *
 * Order carries meaning: llama-server lets a later occurrence of a flag win, so
 * the flags a model asks for (`models.json` `llamaCppArgs`) sit ahead of the
 * user's parameter box — a model can recommend speculative decoding, and a user
 * who typed a conflicting flag by hand still overrides it. `--host` is appended
 * last so nothing can move the server off loopback.
 */
export function buildLlmServerArgs(options: {
  modelPath: string
  port: number
  contextSize: number
  modelParameters: string[]
  userParameters: string[]
}): string[] {
  return [
    '--model',
    options.modelPath,
    '--port',
    options.port.toString(),
    '--ctx-size',
    options.contextSize.toString(),
    ...options.modelParameters,
    ...options.userParameters,
    '--host',
    '127.0.0.1',
  ]
}

interface LlamaServerProcess {
  process: ChildProcess
  port: number
  modelPath: string
  modelRepoId: string
  type: 'llm' | 'embedding'
  contextSize?: number
  isReady: boolean
}

/**
 * Whether a server can listen on `port` on loopback right now. Asked with a bind
 * attempt because that is the only thing that answers it: `get-port` refuses a
 * port it handed out in the last 15 seconds (its guard against two callers
 * racing for one), which is exactly the window a server restart falls into.
 */
async function canListenOn(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createTcpServer()
    probe.once('error', () => resolve(false))
    probe.listen({ host: '127.0.0.1', port }, () => probe.close(() => resolve(true)))
  })
}

export class LlamaCppBackendService implements ApiService {
  readonly name = 'llama-cpp-backend' as BackendServiceName
  baseUrl: string
  port: number
  readonly isRequired: boolean = false
  readonly win: BrowserWindow
  readonly settings: LocalSettings

  // Service directories
  readonly baseDir = app.isPackaged ? packagedResourcesRoot() : path.join(__dirname, '../../../')
  readonly serviceDir: string
  readonly llamaCppSsdOffloadConfigPath: string
  readonly llamaCppSsdOffloadEmbeddingConfigPath: string
  devices: InferenceDevice[] = [{ id: '0', name: 'Auto select device', selected: true }]

  // Health endpoint
  healthEndpointUrl: string

  // Status tracking
  currentStatus: BackendStatus = 'uninitializedStatus'
  isSetUp: boolean = false
  desiredStatus: BackendStatus = 'uninitializedStatus'
  /** True while an install runs for this service — see `ApiService.setUpInProgress`. */
  setUpInProgress: boolean = false
  /** Settles once an outdated aiDAPTIV build has been replaced; checked once per launch. */
  private ssdOffloadOverwrite: Promise<void> | undefined

  // Model server processes
  private llamaLlmProcess: LlamaServerProcess | null = null
  private llamaEmbeddingProcess: LlamaServerProcess | null = null
  private currentLlmModel: string | null = null
  private currentContextSize: number | null = null
  /** The model's own `llamaCppArgs` the running LLM server was launched with. */
  private currentModelArgs: string | null = null
  /** The device the running servers were launched with; a device change relaunches them. */
  private currentLlmDeviceId: string | null = null
  private currentEmbeddingDeviceId: string | null = null
  /** The Session device the next readiness launch uses; null means the machine selection. */
  private deviceOverride: DeviceChoice | null = null
  /**
   * The full command line the running LLM server was launched with. Flags are
   * baked into the process, so this is the only place the effective sampling /
   * offload / speculative-decoding setup of a turn can be read back from.
   */
  private currentLlmServerArgs: string[] | null = null
  private currentEmbeddingModel: string | null = null
  /** Port the LLM server last ran on, so a relaunch can take it back. */
  private lastLlmPort: number | null = null

  // Store last startup error details for persistence
  private lastStartupErrorDetails: ErrorDetails | null = null

  // Cached installed version for inclusion in service info updates (active variant)
  private cachedInstalledVersion: { version: string; releaseTag?: string } | undefined = undefined
  /** Standard-tree llama-cpp/ — independent of active variant (UI shows both rows). */
  private cachedStandardInstallVersion: { version: string; releaseTag?: string } | undefined =
    undefined
  /** Phison-tree llama-cpp-phison/ */
  private cachedPhisonInstallVersion: { version: string; releaseTag?: string } | undefined =
    undefined

  // Logger
  readonly appLogger = appLoggerInstance

  private version = 'b7278'

  private llamaCppParametersString: string = LLAMACPP_DEFAULT_PARAMETERS
  private llamaCppBuildVariant: LlamaCppBuildVariant = 'standard'

  updatePort(newPort: number) {
    this.port = newPort
    this.baseUrl = `http://127.0.0.1:${newPort}`
    this.healthEndpointUrl = `${this.baseUrl}/health`
  }

  private llamaCppDirForVariant(variant: LlamaCppBuildVariant): string {
    return llamaCppPhison.getLlamaCppDirForVariant(this.serviceDir, variant)
  }

  /** Directory for the currently selected build variant (standard vs Phison use separate trees). */
  private getActiveLlamaCppDir(): string {
    return this.llamaCppDirForVariant(this.llamaCppBuildVariant)
  }

  private getActiveLlamaCppExePath(): string {
    return llamaCppPhison.getActiveLlamaCppExePath(this.serviceDir, this.llamaCppBuildVariant)
  }

  private getZipPathForVariant(variant: LlamaCppBuildVariant): string {
    return llamaCppPhison.getZipPathForVariant(this.serviceDir, variant, platformExtension)
  }

  /** Both variants: an orphan may predate a switch of the selected build. */
  orphanSignatures(): ProcessSignature[] {
    return (['standard', 'ssd-offload'] as const).map((variant) => [
      llamaCppPhison.getActiveLlamaCppExePath(this.serviceDir, variant),
    ])
  }

  ownedPids(): number[] {
    return [this.llamaLlmProcess?.process.pid, this.llamaEmbeddingProcess?.process.pid].filter(
      (pid): pid is number => pid !== undefined,
    )
  }

  subServerPorts(): number[] {
    return [this.llamaLlmProcess, this.llamaEmbeddingProcess].flatMap((server) =>
      server ? [server.port] : [],
    )
  }

  constructor(name: BackendServiceName, port: number, win: BrowserWindow, settings: LocalSettings) {
    this.name = name
    this.port = port
    this.win = win
    this.settings = settings
    this.baseUrl = `http://127.0.0.1:${port}`
    this.healthEndpointUrl = `${this.baseUrl}/health`

    // Set up paths (binaries live under getActiveLlamaCppDir() — standard vs Phison use different folders)
    this.serviceDir = path.resolve(path.join(this.baseDir, 'LlamaCPP'))
    this.llamaCppSsdOffloadConfigPath = llamaCppPhison.getSsdOffloadConfigPath(this.serviceDir)
    this.llamaCppSsdOffloadEmbeddingConfigPath = llamaCppPhison.getSsdOffloadEmbeddingConfigPath(
      this.serviceDir,
    )
    this.migrateLegacySsdOffloadConfigFile()
    this.ensureSsdOffloadConfigFileSync()
    this.ensureSsdOffloadEmbeddingConfigFileSync()
    this.migrateLegacyPhisonIntoSeparateDirectory()

    this.syncSetupFlagsFromDisk()
    this.appLogger.info(`Service ${this.name} isSetUp: ${this.isSetUp}`, this.name)

    // Repair configs written by older builds — a legacy key name, a debug log
    // path naming a drive that only ever existed on the machine that picked it,
    // or an offload drive letter the current middleware finds on its own —
    // before anything can launch a server against them.
    this.reconcileSsdOffloadConfigs()
      .catch((error) => {
        this.appLogger.warn(
          `Failed to reconcile SSD offload configs on startup: ${error}`,
          this.name,
        )
      })
      .finally(() => {
        this.updateStatus()
      })
  }

  /** The embedding server bakes its device into the launch command too. */
  private embeddingServerNeedsRestart(embeddingModelName: string): boolean {
    return (
      this.currentEmbeddingModel !== embeddingModelName ||
      this.selectedDeviceId() !== this.currentEmbeddingDeviceId ||
      !this.llamaEmbeddingProcess?.isReady
    )
  }

  async ensureBackendReadiness(
    llmModelName: string,
    embeddingModelName?: string,
    contextSize?: number,
    modelArgs?: string,
    device?: DeviceChoice,
  ): Promise<void> {
    this.appLogger.info(
      `Ensuring LlamaCPP backend readiness for LLM: ${llmModelName}, Embedding: ${embeddingModelName ?? 'none'}, Context: ${contextSize ?? 'default'}, Model args: ${modelArgs ?? 'none'}, Device: ${device?.id ?? 'machine default'}`,
      this.name,
    )
    // The device is a launch argument, so a Session's pick only affects the
    // servers this call (re)launches; the machine selection stays untouched.
    this.deviceOverride = device ?? null
    // Launching mid-overwrite would run a build whose directory is being replaced.
    await this.ssdOffloadOverwrite

    try {
      // Handle LLM model
      // A running server is only ever torn down by its `exit` handler, so a
      // process that wedged without exiting (GPU stall, hung worker) would keep
      // its stale `isReady === true` and we'd route requests at a dead server
      // forever. Re-probe `/health` so an unresponsive-but-alive server is
      // treated as needing a relaunch, not reused.
      const llmServerResponsive = await this.isLlmServerResponsive()
      const needsLlmRestart =
        this.currentLlmModel !== llmModelName ||
        (contextSize && contextSize !== this.currentContextSize) ||
        // Model flags are baked into the command line, so a catalog update that
        // changes them only takes effect on a relaunch.
        (modelArgs ?? '') !== (this.currentModelArgs ?? '') ||
        // The device is an env var / launch flag too, so it cannot change in place.
        this.selectedDeviceId() !== this.currentLlmDeviceId ||
        !llmServerResponsive

      if (needsLlmRestart) {
        await this.stopLlamaLlmServer()
        await this.startLlamaLlmServer(llmModelName, contextSize, modelArgs)
        this.appLogger.info(`LLM server ready with model: ${llmModelName}`, this.name)
      } else {
        this.appLogger.info(`LLM server already running with model: ${llmModelName}`, this.name)
      }

      // Handle embedding model if provided
      if (embeddingModelName) {
        const needsEmbeddingRestart = this.embeddingServerNeedsRestart(embeddingModelName)

        if (needsEmbeddingRestart) {
          await this.stopLlamaEmbeddingServer()
          await this.startLlamaEmbeddingServer(embeddingModelName)
          this.appLogger.info(`Embedding server ready with model: ${embeddingModelName}`, this.name)
        } else {
          this.appLogger.info(
            `Embedding server already running with model: ${embeddingModelName}`,
            this.name,
          )
        }
      }

      this.appLogger.info(
        `LlamaCPP backend fully ready - LLM: ${llmModelName}, Embedding: ${embeddingModelName ?? 'none'}`,
        this.name,
      )

      // we still need to communicate status 'running' to backendServices and UI
      this.start()
    } catch (error) {
      this.appLogger.error(
        `Failed to ensure backend readiness - LLM: ${llmModelName}, Embedding: ${embeddingModelName ?? 'none'}: ${error}`,
        this.name,
      )
      throw error
    }
  }

  /**
   * Start (or reuse) ONLY the embedding server, without touching the LLM server.
   * Used by Cloud Mode RAG: the chat LLM is remote, but embeddings must run on a
   * local server. Mirrors the embedding branch of ensureBackendReadiness.
   */
  async ensureEmbeddingServerReady(embeddingModelName: string): Promise<void> {
    await this.ssdOffloadOverwrite
    const needsEmbeddingRestart = this.embeddingServerNeedsRestart(embeddingModelName)

    if (needsEmbeddingRestart) {
      await this.stopLlamaEmbeddingServer()
      await this.startLlamaEmbeddingServer(embeddingModelName)
      this.appLogger.info(`Embedding server ready with model: ${embeddingModelName}`, this.name)
    } else {
      this.appLogger.info(
        `Embedding server already running with model: ${embeddingModelName}`,
        this.name,
      )
    }
  }

  /**
   * Get the embedding server URL if an embedding server is running
   * @returns The embedding server base URL, or null if no embedding server is running
   */
  getEmbeddingServerUrl(): string | null {
    if (this.llamaEmbeddingProcess?.isReady) {
      return `http://127.0.0.1:${this.llamaEmbeddingProcess.port}`
    }
    return null
  }

  async selectDevice(deviceId: string): Promise<void> {
    if (!this.devices.find((d) => d.id === deviceId)) return
    this.devices = this.devices.map((d) => ({ ...d, selected: d.id === deviceId }))
    // A machine-level pick replaces any Session override: the wizard's Default
    // GPU is what the next plain launch must use.
    this.deviceOverride = null
    this.updateStatus()
  }

  /**
   * Bootstrap check used by apiServiceRegistry to decide whether to auto-start at app launch.
   * Main process has no persistence of the active variant, so it cold-starts with
   * `llamaCppBuildVariant === 'standard'`; the renderer pushes the persisted Phison variant only
   * after Pinia hydrates. To avoid skipping auto-start when the user has a Phison-only install,
   * consider the service "set up" if either variant's artifacts are on disk. The active-variant
   * spawn happens later in ensureBackendReadiness, by which time the renderer has synced settings.
   *
   * NOTE: distinct from `this.isSetUp` (UI-facing, variant-specific) on purpose.
   */
  serviceIsSetUp(): boolean {
    return this.computeStandardArtifactsReady() || this.computePhisonArtifactsReady()
  }

  /**
   * Setup depends on the active variant directory. Standard and Phison installs are separate trees
   * under LlamaCPP/ so switching variants does not delete the other build.
   */
  private computeStandardArtifactsReady(): boolean {
    return llamaCppPhison.computeStandardArtifactsReady(this.serviceDir)
  }

  private computePhisonArtifactsReady(): boolean {
    return llamaCppPhison.computePhisonArtifactsReady(this.serviceDir)
  }

  private computeIsSetUp(): boolean {
    return llamaCppPhison.computeVariantArtifactsReady(this.serviceDir, this.llamaCppBuildVariant)
  }

  private syncSetupFlagsFromDisk(): void {
    const wasSetUp = this.isSetUp
    this.isSetUp = this.computeIsSetUp()
    if (
      !this.isSetUp &&
      wasSetUp &&
      this.currentStatus !== 'installing' &&
      this.currentStatus !== 'running' &&
      this.currentStatus !== 'starting'
    ) {
      this.currentStatus = 'notInstalled'
    } else if (
      this.isSetUp &&
      !wasSetUp &&
      (this.currentStatus === 'notInstalled' || this.currentStatus === 'uninitializedStatus')
    ) {
      this.currentStatus = 'notYetStarted'
    }
    if (this.currentStatus === 'uninitializedStatus') {
      this.currentStatus = 'notInstalled'
    }
    void this.refreshDualVariantVersionCaches().then(() => this.updateStatus())
  }

  async detectDevices() {
    try {
      // Check if llama-server.exe exists
      if (!filesystem.existsSync(this.getActiveLlamaCppExePath())) {
        this.appLogger.warn('llama-server.exe not found, using default device', this.name)
        this.devices = withSelectedDevice(
          withCpuDevice([]).map((d) => ({ ...d, selected: false })),
          this.settings.lastSelectedDevicePerBackend[this.name],
          (ds) => ds[0],
        )
        return
      }

      this.appLogger.info('Detecting devices using llama-server --list-devices', this.name)

      const { stdout, stderr } = await execAsync(
        `"${this.getActiveLlamaCppExePath()}" --list-devices`,
        {
          cwd: this.getActiveLlamaCppDir(),
          env: {
            ...process.env,
          },
          timeout: 10000, // 10 second timeout
        },
      )

      const availableDevices: Array<{ id: string; name: string }> = []
      // Phison's llama-server fork (and recent upstream builds) write "Available devices:" + entries
      // to stderr, not stdout. Parse both streams so detection is robust across build flavors.
      // Device entries always end with a memory tuple like `(<N> MiB, <N> MiB free)` — log lines
      // emitted on stderr after the header (`build:`, `load_backend:`, etc.) don't, so use that
      // as the device-row discriminator. Works across Vulkan / CUDA / SYCL / HIP / MTL / BLAS / etc.
      const lines = `${stdout}\n${stderr}`
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')

      let foundDevicesSection = false
      for (const line of lines) {
        if (line.startsWith('Available devices:')) {
          foundDevicesSection = true
          continue
        }

        if (foundDevicesSection && line.includes(':')) {
          const colonIndex = line.indexOf(':')
          if (colonIndex <= 0) continue

          const deviceInfo = line.substring(colonIndex + 1).trim()
          const lastParenIndex = deviceInfo.lastIndexOf('(')
          if (lastParenIndex <= 0) continue
          const memoryInfo = deviceInfo.substring(lastParenIndex)
          if (
            !memoryInfo.includes('MiB') &&
            !memoryInfo.includes('GiB') &&
            !memoryInfo.includes('free')
          ) {
            continue
          }

          let deviceId = line.substring(0, colonIndex).trim()
          // Strip the alpha backend prefix when followed by a numeric suffix so id stays consistent
          // with the prior Vulkan-only behavior (`Vulkan0` → `0`, `MTL0` → `0`, `CUDA0` → `0`).
          // Backends without a numeric suffix (e.g. `BLAS`) keep their id as-is.
          const numericSuffixMatch = deviceId.match(/(\d+)$/)
          if (numericSuffixMatch && /^[A-Za-z]+\d+$/.test(deviceId)) {
            deviceId = numericSuffixMatch[1]
          }

          const deviceName = deviceInfo.substring(0, lastParenIndex).trim()
          availableDevices.push({ id: deviceId, name: deviceName })
        }
      }

      const deviceChoices = withCpuDevice(availableDevices)
      this.appLogger.info(`detected devices: ${JSON.stringify(deviceChoices, null, 2)}`, this.name)

      // When the build exposes no GPU backend (e.g. the CPU-only ubuntu-x64
      // build, or a Vulkan build without a usable ICD/driver), --list-devices
      // returns nothing. `withCpuDevice` keeps a valid entry for that case so
      // the UI selector never renders with value=undefined. On first run (no
      // persisted choice) auto-select the best available device — dedicated GPU
      // > integrated GPU > NPU > CPU — and persist it as the user's selection.
      // Falls back to the first device when detection is inconclusive,
      // preserving the previous default.
      const bestId = await resolveDefaultDevice(
        availableDevices,
        this.settings.lastSelectedDevicePerBackend,
        this.name,
        this.settings.preferredDevice,
        this.settings.lastSelectedDeviceUuidPerBackend,
      )
      this.devices = withSelectedDevice(
        deviceChoices.map((d) => ({ ...d, selected: false })),
        this.settings.lastSelectedDevicePerBackend[this.name],
        (ds) => ds.find((d) => d.id === bestId) ?? ds[0],
        this.settings.lastSelectedDeviceUuidPerBackend[this.name],
      )
    } catch (error) {
      this.appLogger.error(`Failed to detect devices: ${error}`, this.name)
      this.devices = withSelectedDevice(
        withCpuDevice([]).map((d) => ({ ...d, selected: false })),
        this.settings.lastSelectedDevicePerBackend[this.name],
        (ds) => ds[0],
      )
    }
    this.updateStatus()
  }

  get_info(): ApiServiceInformation {
    if (this.currentStatus === 'uninitializedStatus') {
      this.currentStatus = this.isSetUp ? 'notYetStarted' : 'notInstalled'
    }
    return {
      serviceName: this.name,
      status: this.currentStatus,
      baseUrl: this.baseUrl,
      port: this.port,
      isSetUp: this.isSetUp,
      isRequired: this.isRequired,
      devices: this.devices,
      llamaCppSsdOffloadConfigPath: this.getRelativeSsdOffloadConfigPath(),
      errorDetails: this.lastStartupErrorDetails,
      installedVersion: this.cachedInstalledVersion,
      llamaCppStandardArtifactReady: this.computeStandardArtifactsReady(),
      llamaCppPhisonArtifactReady: this.computePhisonArtifactsReady(),
      llamaCppStandardInstalledVersion: this.cachedStandardInstallVersion,
      llamaCppPhisonInstalledVersion: this.cachedPhisonInstallVersion,
    }
  }

  /** The running LLM server's command line, or null when none is running. */
  llmServerArgs(): string[] | null {
    return this.llamaLlmProcess ? this.currentLlmServerArgs : null
  }

  /** The device the running LLM server was launched on; '' when it took the default. */
  llmServerDevice(): string | null {
    return this.llamaLlmProcess ? (this.currentLlmDeviceId ?? '') : null
  }

  setStatus(status: BackendStatus) {
    this.currentStatus = status
    this.updateStatus()
  }

  updateStatus() {
    emitServiceUpdate(this.get_info())
  }

  async updateSettings(settings: ServiceSettings): Promise<void> {
    if (settings.version) {
      this.version = settings.version
      this.appLogger.info(`applied new LlamaCPP version ${this.version}`, this.name)
    }
    if (typeof settings.llamaCppParameters === 'string') {
      this.llamaCppParametersString = settings.llamaCppParameters
      this.appLogger.info(
        `applied new LlamaCPP startup parameters: ${this.llamaCppParametersString}`,
        this.name,
      )
    }
    if (
      settings.llamaCppBuildVariant === 'standard' ||
      settings.llamaCppBuildVariant === 'ssd-offload'
    ) {
      const variantChanged = this.llamaCppBuildVariant !== settings.llamaCppBuildVariant
      this.llamaCppBuildVariant = settings.llamaCppBuildVariant
      this.appLogger.info(
        `applied new LlamaCPP build variant: ${this.llamaCppBuildVariant}`,
        this.name,
      )
      // The standard and ssd-offload variants live in different binary trees
      // (`getActiveLlamaCppDir()` resolves them per-variant). If a server is
      // already running, it is still using the previous variant's executable —
      // tear it down so the next `ensureBackendReadiness` call boots the new
      // binary instead of silently keeping the old one alive.
      if (variantChanged) {
        await this.stopLlamaLlmServer()
        await this.stopLlamaEmbeddingServer()
      }
    }
    this.syncSetupFlagsFromDisk()
    // Main boots as 'standard'; this push is the first point the Phison variant is known.
    if (this.llamaCppBuildVariant === 'ssd-offload') {
      this.ssdOffloadOverwrite ??= this.overwriteOutdatedSsdOffloadBuild()
    }
  }

  async getInstalledVersion(): Promise<{ version?: string; releaseTag?: string } | undefined> {
    if (!this.isSetUp) return undefined
    return this.probeInstalledVersionInDir(this.getActiveLlamaCppDir())
  }

  private async probeInstalledVersionInDir(
    binDir: string,
  ): Promise<{ version: string; releaseTag?: string } | undefined> {
    const exe = path.join(binDir, binary('llama-server'))
    if (!filesystem.existsSync(exe)) return undefined
    try {
      const result = await execAsync(`"${exe}" --version`, {
        cwd: binDir,
        env: {
          ...process.env,
        },
        // Generous, because the first run of a freshly downloaded build is the
        // slow one: macOS verifies every new binary and dylib before it starts,
        // which took the better part of ten seconds on an M-series machine.
        timeout: 30000,
      })
      const build = parseLlamaCppBuildNumber(result.stderr)
      this.appLogger.info(
        `probeInstalledVersionInDir: ${result.stdout}, ${result.stderr}, ${build}`,
        this.name,
      )
      if (build) return { version: build }
    } catch (e) {
      this.appLogger.warn(`probeInstalledVersionInDir failed: ${e}`, this.name)
    }
    return undefined
  }

  /** Refreshes per-directory version caches and `cachedInstalledVersion` for the active variant. */
  private async refreshDualVariantVersionCaches(): Promise<void> {
    try {
      const standardVer = this.computeStandardArtifactsReady()
        ? await this.probeInstalledVersionInDir(this.llamaCppDirForVariant('standard'))
        : undefined
      this.cachedStandardInstallVersion =
        standardVer?.version !== undefined
          ? {
              version: standardVer.version,
              ...(standardVer.releaseTag && { releaseTag: standardVer.releaseTag }),
            }
          : undefined

      const phisonVer = this.computePhisonArtifactsReady()
        ? await this.probeInstalledVersionInDir(this.llamaCppDirForVariant('ssd-offload'))
        : undefined
      this.cachedPhisonInstallVersion =
        phisonVer?.version !== undefined
          ? {
              version: phisonVer.version,
              ...(phisonVer.releaseTag && { releaseTag: phisonVer.releaseTag }),
            }
          : undefined

      this.cachedInstalledVersion =
        this.llamaCppBuildVariant === 'ssd-offload'
          ? this.cachedPhisonInstallVersion
          : this.cachedStandardInstallVersion
    } catch (error) {
      this.appLogger.warn(`refreshDualVariantVersionCaches: ${error}`, this.name)
      this.cachedStandardInstallVersion = undefined
      this.cachedPhisonInstallVersion = undefined
      this.cachedInstalledVersion = undefined
    }
  }

  async *set_up(): AsyncIterable<SetupProgress> {
    this.setStatus('installing')
    this.appLogger.info('setting up service', this.name)

    let currentStep = 'start'

    try {
      currentStep = 'start'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'starting to set up LlamaCPP service',
      }

      // Create service directory if it doesn't exist
      if (!filesystem.existsSync(this.serviceDir)) {
        filesystem.mkdirSync(this.serviceDir, { recursive: true })
      }
      await this.ensureSsdOffloadConfigFile()

      currentStep = 'download'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: `downloading LlamaCPP`,
      }

      await this.downloadLlamacpp()

      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'download complete',
      }

      // Extract Llamacpp ZIP file
      currentStep = 'extract'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'extracting LlamaCPP',
      }

      await this.extractLlamacpp()
      await this.ensureSsdOffloadConfigFile()

      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'extraction complete',
      }

      if (this.llamaCppBuildVariant === 'ssd-offload') {
        currentStep = 'configure-service'
        yield {
          serviceName: this.name,
          step: currentStep,
          status: 'executing',
          debugMessage: 'requesting permission to configure SSD offload Windows service',
        }

        await this.ensureSsdOffloadWindowsService()

        yield {
          serviceName: this.name,
          step: currentStep,
          status: 'executing',
          debugMessage: 'SSD offload Windows service configured',
        }
      }

      await this.reconcileSsdOffloadConfigs()
      this.syncSetupFlagsFromDisk()
      this.setStatus('notYetStarted')

      currentStep = 'end'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'success',
        debugMessage: 'service set up completely',
      }
    } catch (e) {
      this.appLogger.warn(`Set up of service failed due to ${e}`, this.name, true)
      this.setStatus('installationFailed')

      const errorDetails = await createEnhancedErrorDetails(e, `${currentStep} operation`)

      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'failed',
        debugMessage: `Failed to setup LlamaCPP service due to ${e}`,
        errorDetails,
      }
    }
  }

  private async downloadLlamacpp(): Promise<void> {
    const zipPath = this.getZipPathForVariant(this.llamaCppBuildVariant)
    const downloadUrl = this.resolveDownloadUrl()
    this.appLogger.info(`Downloading Llamacpp from ${downloadUrl}`, this.name)

    // Delete existing zip if it exists
    if (filesystem.existsSync(zipPath)) {
      this.appLogger.info(`Removing existing Llamacpp zip file`, this.name)
      filesystem.removeSync(zipPath)
    }

    // Using electron net for better proxy support
    const response = await fetchInstallArtifact(downloadUrl)
    if (!response.ok || response.status !== 200 || !response.body) {
      throw new Error(`Failed to download Llamacpp: ${response.statusText}`)
    }

    // Stream to disk rather than buffering the whole archive in memory (these
    // builds are hundreds of MB, and the CUDA ones considerably more).
    try {
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        filesystem.createWriteStream(zipPath),
      )
    } catch (e) {
      // A partial file would later fail extraction with a confusing error, and
      // `downloadLlamacpp` is retried on the next attempt — remove it now.
      filesystem.removeSync(zipPath)
      throw new Error(`Failed to download Llamacpp: ${e}`)
    }

    // These assets are GitHub release binaries resolved from a user-selectable
    // version, so there is no published checksum to pin against (unlike the
    // portable-git archive, whose exact release is hardcoded). Validate what can
    // be validated: the full advertised length arrived, and what arrived is an
    // archive rather than an HTML error page or a proxy interstitial.
    await this.assertDownloadedArchiveIsIntact(zipPath, response.headers.get('content-length'))

    this.appLogger.info(`Llamacpp archive downloaded successfully`, this.name)
  }

  private async assertDownloadedArchiveIsIntact(
    archivePath: string,
    contentLengthHeader: string | null,
  ): Promise<void> {
    const failAndRemove = (reason: string): never => {
      filesystem.removeSync(archivePath)
      throw new Error(`Failed to download Llamacpp: ${reason}`)
    }

    const { size } = await filesystem.stat(archivePath)
    const expectedSize = Number(contentLengthHeader)
    if (contentLengthHeader && Number.isFinite(expectedSize) && size !== expectedSize) {
      failAndRemove(`download truncated (${size} of ${expectedSize} bytes)`)
    }

    // Match the format actually downloaded (`platformExtension`): a zip on
    // Windows, a gzipped tarball everywhere else. Checking for the zip signature
    // unconditionally would reject every valid Linux/macOS download.
    const [signature, formatName] =
      platformExtension === 'zip'
        ? [Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'zip archive'] // 'PK\x03\x04'
        : [Buffer.from([0x1f, 0x8b]), 'gzip archive']

    const header = Buffer.alloc(signature.length)
    const handle = await filesystem.open(archivePath, 'r')
    try {
      await filesystem.read(handle, header, 0, signature.length, 0)
    } finally {
      await filesystem.close(handle)
    }
    if (!header.equals(signature)) {
      failAndRemove(`downloaded file is not a ${formatName}`)
    }
  }

  private resolveDownloadUrl(): string {
    // Linux: pick the GPU-accelerated Vulkan build when a Vulkan ICD loader is
    // present, mirroring the win-vulkan-x64 build used on Windows. Falls back to
    // the CPU-only ubuntu-x64 build when Vulkan isn't available.
    const linuxArch = this.linuxHasVulkan() ? 'ubuntu-vulkan-x64' : 'ubuntu-x64'
    if (process.platform === 'linux') {
      this.appLogger.info(
        linuxArch === 'ubuntu-vulkan-x64'
          ? 'Linux Vulkan loader detected — using GPU (ubuntu-vulkan-x64) llama.cpp build'
          : 'Linux Vulkan loader not found — using CPU-only (ubuntu-x64) llama.cpp build',
        this.name,
      )
    }
    const platformArchMap: Record<string, string> = {
      darwin: 'macos-arm64',
      linux: linuxArch,
      win32: 'win-vulkan-x64',
    }
    const platformArch = platformArchMap[process.platform] ?? 'win-vulkan-x64'
    return llamaCppPhison.resolveLlamaCppDownloadUrl(
      this.version,
      this.llamaCppBuildVariant,
      platformExtension,
      platformArch,
    )
  }

  /**
   * Detect whether a Vulkan ICD loader is installed on Linux. When present we
   * download the GPU-accelerated llama.cpp build so `--gpu-layers 999` offloads
   * to the Intel GPU via Vulkan (same as Windows' win-vulkan-x64 build).
   * Delegates to the shared, distro-robust + logged detector.
   */
  private linuxHasVulkan(): boolean {
    return linuxHasVulkanLoader()
  }

  private async extractLlamacpp(): Promise<void> {
    const zipPath = this.getZipPathForVariant(this.llamaCppBuildVariant)
    const targetDir = this.getActiveLlamaCppDir()
    this.appLogger.info(`Extracting LlamaCPP to ${targetDir}`, this.name)

    // Delete existing variant directory only (other variant folder is left intact).
    // Phison-only: stop Windows service scripts + ada.exe before removing llama-cpp-phison/.
    // Standard GGUF reinstall must not touch ada/Phison — same as pre–SSD-offload behavior.
    if (filesystem.existsSync(targetDir)) {
      if (this.llamaCppBuildVariant === 'ssd-offload') {
        await this.stopSsdOffloadArtifactsForCleanup()
      }
      this.appLogger.info(`Removing existing LlamaCPP directory`, this.name)
      await this.removeDirectoryWithRetries(targetDir)
    }

    filesystem.mkdirSync(targetDir, { recursive: true })

    try {
      await extract(zipPath, targetDir)
      const llamaServerBinary = binary('llama-server')
      if (!filesystem.existsSync(path.join(targetDir, llamaServerBinary))) {
        const sourceDir = this.findParentOfBinary(targetDir, llamaServerBinary)
        if (!sourceDir) {
          throw new Error(`Could not find ${llamaServerBinary} in extracted LlamaCPP archive`)
        }

        this.flattenExtractedArchive(sourceDir, targetDir)
      }

      this.appLogger.info(`LlamaCPP extracted successfully`, this.name)
    } catch (error) {
      this.appLogger.error(`Failed to extract LlamaCPP: ${error}`, this.name)
      throw error
    }
  }

  private findParentOfBinary(dir: string, binaryName: string): string | undefined {
    for (const entry of filesystem.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isFile() && entry.name === binaryName) return dir
      if (entry.isDirectory()) {
        const found = this.findParentOfBinary(fullPath, binaryName)
        if (found) return found
      }
    }
    return undefined
  }

  private flattenExtractedArchive(sourceDir: string, targetDir: string): void {
    if (path.resolve(sourceDir) === path.resolve(targetDir)) {
      return
    }

    for (const file of filesystem.readdirSync(sourceDir)) {
      const sourcePath = path.join(sourceDir, file)
      const targetPath = path.join(targetDir, file)

      if (path.resolve(sourcePath) === path.resolve(targetPath)) {
        continue
      }

      filesystem.moveSync(sourcePath, targetPath, { overwrite: true })
    }
  }

  private getRelativeSsdOffloadConfigPath(): string {
    return llamaCppPhison.getRelativeSsdOffloadConfigPath(
      this.serviceDir,
      this.llamaCppBuildVariant,
      this.llamaCppSsdOffloadConfigPath,
    )
  }

  private getRelativeSsdOffloadEmbeddingConfigPath(): string {
    return llamaCppPhison.getRelativeSsdOffloadConfigPath(
      this.serviceDir,
      this.llamaCppBuildVariant,
      this.llamaCppSsdOffloadEmbeddingConfigPath,
    )
  }

  private async reconcileSsdOffloadConfigs(): Promise<void> {
    await this.ensureSsdOffloadConfigFile()
    const logger = {
      info: (message: string) => this.appLogger.info(message, this.name),
      warn: (message: string) => this.appLogger.warn(message, this.name),
    }
    for (const configPath of [
      this.llamaCppSsdOffloadConfigPath,
      this.llamaCppSsdOffloadEmbeddingConfigPath,
    ]) {
      await llamaCppPhison.reconcileSsdOffloadConfig(configPath, this.serviceDir, logger)
    }
  }

  /**
   * Older builds extracted Phison into `llama-cpp/`. Move that tree to `llama-cpp-phison/` once so
   * standard GGUF can use `llama-cpp/` again without overwriting Phison.
   */
  private migrateLegacyPhisonIntoSeparateDirectory(): void {
    llamaCppPhison.migrateLegacyPhisonIntoSeparateDirectory(this.serviceDir, {
      info: (message) => this.appLogger.info(message, this.name),
      warn: (message) => this.appLogger.warn(message, this.name),
    })
  }

  private migrateLegacySsdOffloadConfigFile(): void {
    llamaCppPhison.migrateLegacySsdOffloadConfigFile(
      this.serviceDir,
      this.llamaCppSsdOffloadConfigPath,
    )
  }

  private ensureSsdOffloadConfigFileSync(): void {
    llamaCppPhison.ensureSsdOffloadConfigFileSync(
      this.serviceDir,
      this.llamaCppSsdOffloadConfigPath,
    )
  }

  private async ensureSsdOffloadEmbeddingConfigFile(): Promise<void> {
    await llamaCppPhison.ensureSsdOffloadEmbeddingConfigFile(
      this.serviceDir,
      this.llamaCppSsdOffloadEmbeddingConfigPath,
    )
  }

  private ensureSsdOffloadEmbeddingConfigFileSync(): void {
    llamaCppPhison.ensureSsdOffloadEmbeddingConfigFileSync(
      this.serviceDir,
      this.llamaCppSsdOffloadEmbeddingConfigPath,
    )
  }

  private async ensureSsdOffloadConfigFile(): Promise<void> {
    await llamaCppPhison.ensureSsdOffloadConfigFile(
      this.serviceDir,
      this.llamaCppSsdOffloadConfigPath,
    )
    await this.ensureSsdOffloadEmbeddingConfigFile()
  }

  private async ensureSsdOffloadWindowsService(): Promise<void> {
    if (process.platform !== 'win32' || this.llamaCppBuildVariant !== 'ssd-offload') {
      return
    }

    const activeDir = this.getActiveLlamaCppDir()
    const deleteScriptPath = path.join(
      activeDir,
      llamaCppPhison.LLAMACPP_SSD_OFFLOAD_DELETE_SERVICE_SCRIPT,
    )
    const createScriptPath = path.join(
      activeDir,
      llamaCppPhison.LLAMACPP_SSD_OFFLOAD_CREATE_SERVICE_SCRIPT,
    )

    for (const scriptPath of [deleteScriptPath, createScriptPath]) {
      if (!filesystem.existsSync(scriptPath)) {
        throw new Error(`Required SSD offload setup script not found: ${scriptPath}`)
      }
    }

    // Run the delete + create service scripts inside a single elevated session so the user
    // only sees one UAC prompt for the whole configure step instead of one prompt per script.
    await this.runElevatedBatch(
      [`call "${deleteScriptPath}"`, `call "${createScriptPath}"`],
      activeDir,
    )
  }

  private async stopSsdOffloadArtifactsForCleanup(): Promise<void> {
    if (process.platform !== 'win32') {
      return
    }

    const dirs = llamaCppPhison.phisonCleanupDirs(this.serviceDir)
    if (dirs.length === 0) {
      return
    }

    // One elevated session for every tree that still has the service. taskkill
    // returns non-zero when ada.exe is not running; the batch runs every line.
    const commands: string[] = []
    for (const dir of dirs) {
      const deleteScriptPath = path.join(
        dir,
        llamaCppPhison.LLAMACPP_SSD_OFFLOAD_DELETE_SERVICE_SCRIPT,
      )
      commands.push(`cd /d "${dir}"`)
      if (filesystem.existsSync(deleteScriptPath)) {
        commands.push(`call "${deleteScriptPath}"`)
      }
      commands.push(`taskkill /F /IM "${llamaCppPhison.LLAMACPP_SSD_OFFLOAD_PROCESS_NAME}" /T`)
    }

    try {
      this.appLogger.info(
        `Stopping SSD offload Windows service and ${llamaCppPhison.LLAMACPP_SSD_OFFLOAD_PROCESS_NAME} before cleanup`,
        this.name,
      )
      await this.runElevatedBatch(commands, dirs[0])
    } catch (error) {
      this.appLogger.warn(
        `Failed to stop SSD offload artifacts before cleanup: ${error}`,
        this.name,
      )
    }
  }

  private async runElevatedBatch(commands: string[], workingDirectory: string): Promise<void> {
    await runElevatedBatch(commands, workingDirectory, { name: this.name, logger: this.appLogger })
  }

  private async removeDirectoryWithRetries(targetDir: string): Promise<void> {
    const maxAttempts = 5

    // On Linux/macOS, unlink()/rmdir() need write permission on the parent dir,
    // so a read-only directory in an extracted release tarball would otherwise
    // fail every attempt with EACCES (retries don't change permissions). Strip
    // the read-only bit up front, and again before each retry, so reinstall works.
    await restoreTreeWritePermissions(targetDir)

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        filesystem.removeSync(targetDir)
        return
      } catch (error) {
        if (attempt === maxAttempts) {
          throw error
        }

        const message = error instanceof Error ? error.message : String(error)
        this.appLogger.warn(
          `Failed to remove ${targetDir} on attempt ${attempt}/${maxAttempts}: ${message}`,
          this.name,
        )
        if ((error as NodeJS.ErrnoException)?.code === 'EACCES') {
          await restoreTreeWritePermissions(targetDir)
        }
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
  }

  async start(): Promise<BackendStatus> {
    // An install is rewriting this service's directory right now — don't report it
    // as ready mid-install (the binaries it would serve may not exist yet).
    if (this.setUpInProgress) {
      this.appLogger.info(
        `start() ignored for ${this.name}: an installation is in progress`,
        this.name,
      )
      return this.currentStatus
    }
    // In this architecture, model servers are started on-demand via ensureBackendReadiness
    // This method is kept for ApiService interface compatibility
    if (this.currentStatus === 'running') {
      this.clearLastStartupError()
      return 'running'
    }

    this.appLogger.info(
      `${this.name} service ready - model servers will start on-demand`,
      this.name,
    )
    this.desiredStatus = 'running'
    this.currentStatus = 'running'
    this.clearLastStartupError()
    this.updateStatus()
    return 'running'
  }

  /**
   * Replaces an installed aiDAPTIV build that differs from the one this release downloads,
   * by running the ordinary install over it. A failed download leaves the old build in place.
   */
  private async overwriteOutdatedSsdOffloadBuild(): Promise<void> {
    if (
      process.platform !== 'win32' ||
      this.llamaCppBuildVariant !== 'ssd-offload' ||
      !this.isSetUp
    ) {
      return
    }
    const target = llamaCppPhison.ssdOffloadBuildFromUrl()
    const installed = await this.readInstalledSsdOffloadBuild()
    if (!target || !installed || installed === target) return

    this.appLogger.info(`Replacing aiDAPTIV build ${installed} with ${target}`, this.name)
    this.setUpInProgress = true
    try {
      for await (const progress of this.set_up()) {
        this.appLogger.info(`aiDAPTIV update: ${progress.debugMessage}`, this.name)
        if (progress.status === 'failed' || progress.status === 'success') break
      }
    } finally {
      this.setUpInProgress = false
    }
    // set_up leaves the service at notYetStarted; restore the running state it had.
    if (this.isSetUp && this.desiredStatus === 'running') await this.start()
  }

  private async readInstalledSsdOffloadBuild(): Promise<string | undefined> {
    const exe = path.join(this.llamaCppDirForVariant('ssd-offload'), binary('llama-server'))
    if (!filesystem.existsSync(exe)) return undefined
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`,
        ],
        { timeout: 30000 },
      )
      return llamaCppPhison.ssdOffloadBuildFromProductVersion(stdout)
    } catch (error) {
      this.appLogger.warn(`Could not read the aiDAPTIV build of ${exe}: ${error}`, this.name)
      return undefined
    }
  }

  async stop(): Promise<BackendStatus> {
    this.appLogger.info(
      `Stopping backend ${this.name}. It was in state ${this.currentStatus}`,
      this.name,
    )
    this.desiredStatus = 'stopped'
    this.setStatus('stopping')

    // Stop all model servers
    await this.stopLlamaLlmServer()
    await this.stopLlamaEmbeddingServer()

    this.setStatus('stopped')
    return 'stopped'
  }

  private selectedDevice(): InferenceDevice | undefined {
    return resolveSessionDevice(this.devices, this.deviceOverride ?? undefined)
  }

  private selectedDeviceId(): string | undefined {
    return this.selectedDevice()?.id
  }

  /** Env only for on-demand llama-server processes (LLM / embedding). Phison build uses GGML_VK_DISABLE_F16. */
  private llamaModelServerEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      // The CPU is not a Vulkan device; naming it would only make the build
      // refuse the selector. `--gpu-layers 0` is what keeps it off the GPU.
      ...(isCpuDevice(this.selectedDevice())
        ? {}
        : vulkanDeviceSelectorEnv(this.selectedDeviceId())),
      ...llamaCppPhison.getModelServerEnvAdditions(this.llamaCppBuildVariant),
    }
  }

  /**
   * Liveness probe for the currently-tracked LLM server. Returns false when no
   * server is tracked, the process has died, or `/health` does not answer within
   * a short timeout (wedged/hung server). llama-server's `/health` is a trivial
   * handler that stays responsive even mid-generation, so a short timeout will
   * not produce false negatives for a merely-busy server.
   */
  private async isLlmServerResponsive(): Promise<boolean> {
    const proc = this.llamaLlmProcess
    if (!proc?.isReady || proc.process.killed) {
      return false
    }
    try {
      const response = await fetch(`http://127.0.0.1:${proc.port}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      })
      return response.ok
    } catch {
      this.appLogger.warn(
        `LLM server on port ${proc.port} failed health probe; will relaunch`,
        this.name,
      )
      return false
    }
  }

  /**
   * The port for the LLM server, preferring the one it last ran on.
   *
   * A relaunch of the same server is frequent — every media generation frees the
   * GPU and takes it back — and moving it costs anything that holds its URL for
   * longer than one request. Asking `get-port` during a restart always moves it,
   * since it will not return a port it just handed out, so the previous port is
   * checked directly and only a genuinely occupied one leads to a fresh pick.
   */
  private async allocateLlmPort(): Promise<number> {
    if (this.lastLlmPort !== null && (await canListenOn(this.lastLlmPort))) {
      return this.lastLlmPort
    }
    return getPort({ port: portNumbers(39100, 39199) })
  }

  // Model server management methods
  private async startLlamaLlmServer(
    modelRepoId: string,
    contextSize?: number,
    modelArgs?: string,
  ): Promise<LlamaServerProcess> {
    try {
      const modelPath = this.resolveModelPath(modelRepoId)

      const port = await this.allocateLlmPort()
      this.lastLlmPort = port
      this.updatePort(port)
      this.updateStatus()
      const ctxSize = contextSize ?? 8192

      this.appLogger.info(
        `Starting LLM server for model: ${modelRepoId} on port ${port} with context size ${ctxSize}`,
        this.name,
      )

      const sanitizedParameters = sanitizeUserLlamaCppParameters(
        this.llamaCppParametersString,
        (msg) => this.appLogger.warn(msg, this.name, true),
      )
      // In ssd-offload mode the aiDAPTIV config is not optional: without
      // `--config-file` the runtime falls back to an empty configuration and
      // loads the model with none of the offload budgets the build exists to
      // apply. The flag normally arrives inside the startup-parameter string,
      // which the renderer defaults per build variant — but that string is a
      // single persisted setting shared by both variants, so a value saved
      // while the standard build was selected (or hand-edited) follows the user
      // to the Phison build without it. Appending it here makes the LLM server
      // as robust to that as the embedding server already was; a `--config-file`
      // the user did type still wins, since withConfigFileArg rewrites in place.
      const userParameters = withCpuDeviceParameters(
        llamaCppPhison.isSsdOffloadVariant(this.llamaCppBuildVariant)
          ? llamaCppPhison.withConfigFileArg(
              sanitizedParameters,
              this.getRelativeSsdOffloadConfigPath(),
            )
          : withLoadModeParameters(sanitizedParameters),
        this.selectedDevice(),
      )
      // Flags the model itself asks for (models.json `llamaCppArgs`), e.g.
      // speculative decoding off a model's own MTP head. Sanitized like the
      // user's, because the catalog can be refreshed from a remote repo. They
      // go first so a flag the user typed by hand still wins.
      const modelParameters = sanitizeUserLlamaCppParameters(modelArgs ?? '', (msg) =>
        this.appLogger.warn(msg, this.name, true),
      )
      if (modelParameters.length > 0) {
        this.appLogger.info(
          `Model ${modelRepoId} requests llama-server flags: ${modelParameters.join(' ')}`,
          this.name,
        )
      }
      const args = buildLlmServerArgs({
        modelPath,
        port,
        contextSize: ctxSize,
        modelParameters,
        userParameters,
      })

      const mmprojPath = mmprojPathFor(modelPath)
      if (mmprojPath) {
        args.push('--mmproj', mmprojPath)
        this.appLogger.info(
          `Using mmproj file ${path.basename(mmprojPath)} for model ${modelRepoId}`,
          this.name,
        )
      }

      const childProcess = spawnBackend(this.getActiveLlamaCppExePath(), args, {
        cwd: this.getActiveLlamaCppDir(),
        env: this.llamaModelServerEnv(),
      })

      const llamaProcess: LlamaServerProcess = {
        process: childProcess,
        port,
        modelPath,
        modelRepoId,
        type: 'llm',
        contextSize: ctxSize,
        isReady: false,
      }

      // Track startup failures so we can surface an actionable error to the
      // user instead of silently waiting out the full health-check timeout.
      // The most common failure is the GPU running out of memory for the
      // requested context size (KV cache + compute buffers), which makes
      // llama-server abort during init.
      let memoryFailureDetected = false
      let processExited = false
      let exitCode: number | null = null
      const applicationControl = createApplicationControlWatch()

      const memoryFailureMarkers = [
        'failed to allocate',
        'out of memory',
        'cannot meet free memory target',
        'failed to create context',
      ]
      const scanForMemoryFailure = (msg: string) => {
        const lower = msg.toLowerCase()
        if (memoryFailureMarkers.some((marker) => lower.includes(marker))) {
          memoryFailureDetected = true
        }
      }

      const serverOutput = this.captureServerOutput('[LLM]', (line) => {
        applicationControl.noteText(line)
        // Once a failure is detected the flag never flips back, so there's no
        // need to keep scanning the (high-volume) startup output.
        if (!memoryFailureDetected) {
          scanForMemoryFailure(line)
        }
      })

      // Returns an actionable error message if the server has failed to start,
      // otherwise null. Consumed by waitForServerReady to abort the wait early.
      const getStartupError = (): string | null => {
        // Flushed here rather than in the exit handler: `exit` can fire before
        // the pipes have drained, so the reason a server aborted with is often
        // still in flight at that point and has landed by the next poll.
        serverOutput.flush()
        const blocked = applicationControl.message()
        if (blocked) return blocked
        if (memoryFailureDetected) {
          return `Model failed to load: not enough memory to run "${modelRepoId}" with a context size of ${ctxSize}. Try reducing the context size and load the model again.`
        }
        if (processExited) {
          const tail = serverOutput.tail()
          // The tail is what distinguishes the guess from the answer: an
          // unsupported architecture, a missing DLL and a genuine OOM all reach
          // this line as the same bare exit code.
          return (
            `Model failed to load: the server for "${modelRepoId}" exited unexpectedly (code ${exitCode}). This is often caused by running out of memory — try reducing the context size and load the model again.` +
            (tail ? `\n\nLast output from llama-server:\n${tail}` : '')
          )
        }
        return null
      }

      // Set up process event handlers
      childProcess.stdout!.on('data', serverOutput.handle)

      childProcess.stderr!.on('data', serverOutput.handle)

      childProcess.on('error', (error: Error) => {
        applicationControl.noteError(error)
        this.appLogger.error(`LLM server process error: ${error}`, this.name)
      })

      childProcess.on('exit', (code: number | null) => {
        this.appLogger.info(`LLM server process exited with code: ${code}`, this.name)
        processExited = true
        exitCode = code
        if (this.llamaLlmProcess === llamaProcess) {
          this.llamaLlmProcess = null
          this.currentLlmModel = null
          this.currentContextSize = null
          this.currentModelArgs = null
          this.currentLlmDeviceId = null
        }
      })

      // Wait for server to be ready
      await this.waitForServerReady(
        `http://127.0.0.1:${port}/health`,
        childProcess,
        getStartupError,
      )
      llamaProcess.isReady = true

      this.llamaLlmProcess = llamaProcess
      this.currentLlmModel = modelRepoId
      this.currentContextSize = ctxSize
      this.currentModelArgs = modelArgs ?? null
      this.currentLlmDeviceId = this.selectedDeviceId() ?? null
      this.currentLlmServerArgs = args

      this.appLogger.info(`LLM server ready for model: ${modelRepoId}`, this.name)
      return llamaProcess
    } catch (error) {
      this.appLogger.error(
        `Failed to start LLM server for model ${modelRepoId}: ${error}`,
        this.name,
      )
      throw error
    }
  }

  private async startLlamaEmbeddingServer(modelRepoId: string): Promise<LlamaServerProcess> {
    try {
      await this.ensureSsdOffloadEmbeddingConfigFile()
      const modelPath = this.resolveEmbeddingModelPath(modelRepoId)
      const port = await getPort({ port: portNumbers(39200, 39299) })

      this.appLogger.info(
        `Starting embedding server for model: ${modelRepoId} on port ${port}`,
        this.name,
      )

      const sanitizedParameters = sanitizeUserLlamaCppParameters(
        this.llamaCppParametersString,
        (msg) => this.appLogger.warn(msg, this.name, true),
      )
      const isSsdOffload = llamaCppPhison.isSsdOffloadVariant(this.llamaCppBuildVariant)
      // The startup-parameter string is shared with the LLM server, so in
      // ssd-offload mode it carries `--config-file <LLM config>`. Swap in the
      // embedding server's own config: it needs none of the SSD/VRAM offload
      // budget the LLM config reserves, and reserving it here takes it from
      // the LLM server for the lifetime of the embedding process.
      const userParameters = withCpuDeviceParameters(
        isSsdOffload
          ? llamaCppPhison.withConfigFileArg(
              sanitizedParameters,
              this.getRelativeSsdOffloadEmbeddingConfigPath(),
            )
          : withLoadModeParameters(sanitizedParameters),
        this.selectedDevice(),
      )
      const args = [
        '--embedding',
        '--model',
        modelPath,
        '--port',
        port.toString(),
        '--log-prefix',
        '-b',
        '1024',
        '-ub',
        '1024',
        ...userParameters,
        // ssd-offload only. The standard build keeps llama-server's own default
        // window, unchanged — see PHISON_EMBEDDING_CONTEXT_SIZE for why the
        // Phison build pins one.
        //
        // After the user parameters, unlike the LLM server, which puts its
        // --ctx-size first and lets the user override it. The parameter box is
        // shared between the two servers, so a --ctx-size typed there is meant
        // for the LLM; letting it through here would set a window larger than
        // the -ub above, which a pooled embedding pass cannot batch.
        ...(isSsdOffload
          ? ['--ctx-size', String(llamaCppPhison.PHISON_EMBEDDING_CONTEXT_SIZE)]
          : []),
        // Force-append --host AFTER user params so we always win, even if
        // the user tried to inject their own --host. Defense in depth on
        // top of llama-server's documented default (127.0.0.1).
        '--host',
        '127.0.0.1',
      ]

      const childProcess = spawnBackend(this.getActiveLlamaCppExePath(), args, {
        cwd: this.getActiveLlamaCppDir(),
        env: this.llamaModelServerEnv(),
      })

      const llamaProcess: LlamaServerProcess = {
        process: childProcess,
        port,
        modelPath,
        modelRepoId,
        type: 'embedding',
        isReady: false,
      }
      const applicationControl = createApplicationControlWatch()

      // Set up process event handlers
      const serverOutput = this.captureServerOutput('[Embedding]', (line) => {
        applicationControl.noteText(line)
      })

      childProcess.stdout!.on('data', serverOutput.handle)

      childProcess.stderr!.on('data', serverOutput.handle)

      childProcess.on('error', (error: Error) => {
        applicationControl.noteError(error)
        this.appLogger.error(`Embedding server process error: ${error}`, this.name)
      })

      childProcess.on('exit', (code: number | null) => {
        serverOutput.flush()
        this.appLogger.info(`Embedding server process exited with code: ${code}`, this.name)
        if (this.llamaEmbeddingProcess === llamaProcess) {
          this.llamaEmbeddingProcess = null
          this.currentEmbeddingModel = null
          this.currentEmbeddingDeviceId = null
        }
      })

      // Wait for server to be ready
      await this.waitForServerReady(`http://127.0.0.1:${port}/health`, childProcess, () => {
        serverOutput.flush()
        return applicationControl.message()
      })
      llamaProcess.isReady = true

      this.llamaEmbeddingProcess = llamaProcess
      this.currentEmbeddingModel = modelRepoId
      this.currentEmbeddingDeviceId = this.selectedDeviceId() ?? null

      this.appLogger.info(`Embedding server ready for model: ${modelRepoId}`, this.name)
      return llamaProcess
    } catch (error) {
      this.appLogger.error(
        `Failed to start embedding server for model ${modelRepoId}: ${error}`,
        this.name,
      )
      throw error
    }
  }

  private async stopLlamaLlmServer(): Promise<void> {
    if (this.llamaLlmProcess) {
      this.appLogger.info(`Stopping LLM server for model: ${this.currentLlmModel}`, this.name)
      await terminateProcessTree(this.llamaLlmProcess.process, {
        name: this.name,
        label: 'LLM',
        appLogger: this.appLogger,
      })

      this.llamaLlmProcess = null
      this.currentLlmModel = null
      this.currentContextSize = null
      this.currentModelArgs = null
      this.currentLlmDeviceId = null
    }
  }

  private async stopLlamaEmbeddingServer(): Promise<void> {
    if (this.llamaEmbeddingProcess) {
      this.appLogger.info(
        `Stopping embedding server for model: ${this.currentEmbeddingModel}`,
        this.name,
      )
      await terminateProcessTree(this.llamaEmbeddingProcess.process, {
        name: this.name,
        label: 'embedding',
        appLogger: this.appLogger,
      })

      this.llamaEmbeddingProcess = null
      this.currentEmbeddingModel = null
      this.currentEmbeddingDeviceId = null
    }
  }

  private resolveModelPath(modelRepoId: string): string {
    // Use the same logic as the Python backend
    const modelBasePath = backendModelDir('ggufLLM', this.baseDir)
    const [namespace, repo, ...model] = modelRepoId.split('/')
    const modelPath = path.resolve(
      path.join(modelBasePath, `${namespace}---${repo}`, model.join('/')),
    )

    if (!filesystem.existsSync(modelPath)) {
      throw new Error(`Model file not found: ${modelPath}`)
    }

    return modelPath
  }

  private resolveEmbeddingModelPath(modelRepoId: string): string {
    // Use the same logic as resolveModelPath but with embedding model path
    const modelBasePath = path.join(backendModelDir('embedding', this.baseDir), 'llamaCPP')
    const [namespace, repo, ...model] = modelRepoId.split('/')
    const modelPath = path.resolve(
      path.join(modelBasePath, `${namespace}---${repo}`, model.join('/')),
    )

    if (!filesystem.existsSync(modelPath)) {
      throw new Error(`Embedding model file not found: ${modelPath}`)
    }

    return modelPath
  }

  /**
   * Log everything a model server prints, and keep the tail of it.
   *
   * Every line is logged whatever it looks like. The `I `/`W `/`E ` prefixes
   * only exist when llama-server runs with `--log-prefix`, and that flag
   * reaches it through the user-editable startup-parameter string — the
   * ssd-offload build is configured by a `--config-file` whose parameter string
   * carries no such flag. Keying the log on those prefixes therefore discarded
   * the entire startup log, abort reason included, on precisely the builds
   * whose failures are hardest to guess at from the outside.
   *
   * Output is reassembled into lines before being scanned or logged: a chunk
   * boundary falls wherever the pipe buffer happens to fill, so a marker like
   * `failed to allocate` can otherwise arrive split across two reads and match
   * neither. The trailing partial line is held back until it completes or
   * `flush()` is called at exit — a process that aborts mid-line still gets its
   * last words read.
   */
  private captureServerOutput(
    label: string,
    onLine?: (line: string) => void,
  ): {
    handle: (message: Buffer | string) => void
    flush: () => void
    tail: () => string
  } {
    const tail: string[] = []
    let pending = ''

    const consume = (line: string) => {
      if (line.trim().length === 0) return
      onLine?.(line)
      tail.push(line)
      if (tail.length > SERVER_OUTPUT_TAIL_LINES) tail.shift()

      const level = SERVER_LOG_LEVEL_PATTERN.exec(line)?.[1]
      if (level === 'E') {
        this.appLogger.error(`${label} ${line}`, this.name)
      } else if (level === 'W') {
        this.appLogger.warn(`${label} ${line}`, this.name)
      } else if (level === 'D') {
        // Dropped, but only from the log — the tail above still carries the last
        // of them into a startup error. aiDAPTIV's config sets `verbose: true`,
        // which puts llama-server at maximum log verbosity, and at that level
        // the debug stream is a line per tensor per load: thousands of them,
        // enough to drown every other line in the console.
      } else {
        // Everything else, including output with no level at all: the aiDAPTIV
        // `[MDW]` lines and llama-server's own banner carry no prefix, and they
        // are exactly what the old filter threw away.
        this.appLogger.info(`${label} ${line}`, this.name)
      }
    }

    return {
      handle: (message: Buffer | string) => {
        pending += message.toString()
        const lines = pending.split(/\r?\n/)
        pending = lines.pop() ?? ''
        lines.forEach(consume)
      },
      flush: () => {
        const remainder = pending
        pending = ''
        consume(remainder)
      },
      tail: () => tail.join('\n'),
    }
  }

  private async waitForServerReady(
    healthUrl: string,
    process: ChildProcess,
    getStartupError?: () => string | null,
  ): Promise<void> {
    await waitForServerReadyOrThrow(healthUrl, process, {
      name: this.name,
      maxAttempts: this.llamaCppBuildVariant === 'ssd-offload' ? 500 : 120,
      getStartupError,
      appLogger: this.appLogger,
    })
  }

  // Error management methods for startup failures
  setLastStartupError(errorDetails: ErrorDetails): void {
    this.lastStartupErrorDetails = errorDetails
  }

  getLastStartupError(): ErrorDetails | null {
    return this.lastStartupErrorDetails
  }

  clearLastStartupError(): void {
    this.lastStartupErrorDetails = null
  }

  async uninstall(): Promise<void> {
    await this.stop()
    // Stop ada.exe whenever its tree is still on disk. The selected variant may
    // already be standard, and a standard-only install has nothing to elevate for.
    await this.stopSsdOffloadArtifactsForCleanup()
    this.appLogger.info(`removing LlamaCPP service directory`, this.name)
    await this.removeDirectoryWithRetries(this.serviceDir)
    this.appLogger.info(`removed LlamaCPP service directory`, this.name)
    this.setStatus('notInstalled')
    this.isSetUp = false
    // Clear startup errors when uninstalling
    this.clearLastStartupError()
  }
}
