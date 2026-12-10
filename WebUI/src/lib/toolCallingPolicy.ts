export type ToolCallingPolicyInput = {
  isDemoModeEnabled: boolean
  /** Shared Use option; absent means the Trade-show default (off). */
  demoModeToolCallingDisabled?: boolean
}

/** A tool call reaches image generation past the curated presets' safety settings. */
export function allowsToolCalling(input: ToolCallingPolicyInput): boolean {
  return !input.isDemoModeEnabled || input.demoModeToolCallingDisabled === false
}
