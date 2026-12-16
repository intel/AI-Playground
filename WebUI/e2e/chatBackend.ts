import { test } from '@playwright/test'
import { onLargeIntelMachine, onNvidiaMachine } from './hardware'

/** A chat backend, by its Inferencing picker label. */
export type ChatBackend = {
  label: 'llamaCPP - GGUF' | 'OpenVINO'
  name: 'llama.cpp' | 'OpenVINO'
}

export const LLAMACPP: ChatBackend = { label: 'llamaCPP - GGUF', name: 'llama.cpp' }
export const OPENVINO: ChatBackend = { label: 'OpenVINO', name: 'OpenVINO' }

/** The chat model the tests default to on OpenVINO on an Intel machine of 16 GB or more. */
export const LARGE_INTEL_CHAT_MODEL = 'Qwen4-35B-A3B · int4'

/** Keeps a test that needs no particular backend to the llama.cpp suites, so it runs once. */
export const LLAMACPP_ONLY_TAG = '@llamacpp'

/**
 * The backend the npm script pins with `E2E_BACKEND` (`e2e:llama*`, `e2e:openvino*` and their
 * Hermes twins), or null under the `:full` scripts, which pick one per test.
 */
export function requestedChatBackend(): ChatBackend | null {
  const value = process.env.E2E_BACKEND
  if (!value) return null
  if (value === 'llamacpp') return LLAMACPP
  if (value === 'openvino') return OPENVINO
  throw new Error(`E2E_BACKEND must be "llamacpp" or "openvino", not "${value}"`)
}

/**
 * The backend a test runs on, given the picker's labels (none: the preset is locked to
 * llama.cpp). The pinned one, skipping the test when it is not offered; otherwise OpenVINO on
 * an Intel machine of 16 GB or more, else a random one of the two, never OpenVINO on NVIDIA.
 * Recorded on the test, so a failure says which.
 */
export function chooseChatBackend(offered: readonly string[]): ChatBackend {
  const available = offered.length > 0 ? offered : [LLAMACPP.label]
  const requested = requestedChatBackend()
  if (requested) {
    test.skip(!available.includes(requested.label), `${requested.name} is not offered here`)
  }
  const openVino = available.includes(OPENVINO.label) && !onNvidiaMachine()
  const chosen =
    requested ?? (openVino && (onLargeIntelMachine() || Math.random() < 0.5) ? OPENVINO : LLAMACPP)
  test.info().annotations.push({ type: 'backend', description: chosen.name })
  return chosen
}
