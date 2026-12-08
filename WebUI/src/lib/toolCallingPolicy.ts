export type ToolCallingPolicyInput = {
  isDemoModeEnabled: boolean
  /** Shared Use option; absent means the Trade-show default (off). */
  demoModeToolCallingDisabled?: boolean
  productMode?: string | null
}

/** A tool call reaches image generation past the curated presets' safety settings. */
export function allowsToolCalling(input: ToolCallingPolicyInput): boolean {
  if (input.productMode === 'essentials') return false
  return !input.isDemoModeEnabled || input.demoModeToolCallingDisabled === false
}
