import { execFileSync } from 'node:child_process'
import os from 'node:os'
import { test } from '@playwright/test'

// What counts as heavy: the presets the app itself gates behind its high-memory warning
// ("24GB system or 16GB GPU", presetSwitching.ts), every video preset (12–33 GB peaks in
// docs/vram-measurements.json) and the 128k-context agent presets. On a smaller GPU they
// either fail to load or starve the machine until the whole run is killed.
const HEAVY_GPU_MEMORY_GB = 16

let detected: number | null | undefined

function nvidiaGpuMemoryGb(): number | null {
  try {
    const out = execFileSync(
      'nvidia-smi',
      ['--query-gpu=memory.total', '--format=csv,noheader,nounits'],
      { encoding: 'utf8', timeout: 10_000 },
    )
    const mib = Math.max(...out.trim().split(/\r?\n/).map(Number))
    return Number.isFinite(mib) && mib > 0 ? mib / 1024 : null
  } catch {
    return null
  }
}

/** `E2E_GPU_MEMORY_GB` when set, else what nvidia-smi reports; null when unknown (Intel shared memory). */
export function gpuMemoryGb(): number | null {
  const override = Number(process.env.E2E_GPU_MEMORY_GB)
  if (override > 0) return override
  if (detected === undefined) detected = nvidiaGpuMemoryGb()
  return detected
}

/** An NVIDIA GPU answers nvidia-smi; the app runs in its NVIDIA mode there, without OpenVINO. */
export function onNvidiaMachine(): boolean {
  if (detected === undefined) detected = nvidiaGpuMemoryGb()
  return detected !== null
}

/** Skips OpenVINO-only tests on NVIDIA hardware. Call at describe scope, like skipIfTooHeavy. */
export function skipOpenVinoOnNvidia(what: string): void {
  test.skip(onNvidiaMachine(), `${what} needs OpenVINO, which the NVIDIA mode does not offer`)
}

/** A GPU known to be below the heavy-test threshold; a machine of unknown size is not small. */
export function onSmallGpu(): boolean {
  const gb = gpuMemoryGb()
  return gb !== null && gb < HEAVY_GPU_MEMORY_GB
}

/** A GPU known to reach the heavy-test threshold; a machine of unknown size is not large. */
export function onLargeGpu(): boolean {
  const gb = gpuMemoryGb()
  return gb !== null && gb >= HEAVY_GPU_MEMORY_GB
}

/**
 * An Intel machine (no NVIDIA GPU) with 16 GB or more: `E2E_GPU_MEMORY_GB` when set, else system
 * RAM, which an Intel GPU shares. The chat tests default to OpenVINO's Qwen4-35B-A3B there.
 */
export function onLargeIntelMachine(): boolean {
  if (onNvidiaMachine()) return false
  const gb = gpuMemoryGb() ?? Math.round(os.totalmem() / 1024 ** 3)
  return gb >= HEAVY_GPU_MEMORY_GB
}

/** Skips the current test on a GPU too small for it; a machine of unknown size runs it. */
export function skipIfTooHeavy(what: string): void {
  const gb = gpuMemoryGb()
  test.skip(
    onSmallGpu(),
    `${what} needs ${HEAVY_GPU_MEMORY_GB}+ GB of GPU memory; this machine has ${Math.round(gb ?? 0)} GB`,
  )
}
