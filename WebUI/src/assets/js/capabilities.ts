// Single source of truth for the chat model capabilities surfaced in the UI:
// the icon row next to the selected model, the filter row in the model picker,
// and the prompt-area banner. Keep this list in sync with the model capability
// flags in `store/models.ts` / `store/textInference.ts`.
import { Eye, Brain, Wrench, Bot, type LucideIcon } from 'lucide-vue-next'

export type CapabilityKey = 'vision' | 'reasoning' | 'tools' | 'agentic'

/** The subset of a model's flags that the capability UI reads. */
export type CapabilityFlags = {
  supportsVision?: boolean
  supportsReasoning?: boolean
  supportsToolCalling?: boolean
  supportsAgentic?: boolean
}

export type CapabilityDescriptor = {
  key: CapabilityKey
  /** Corresponding boolean flag on a model. */
  flag: keyof CapabilityFlags
  label: string
  tooltip: string
  /**
   * Shown when the model lacks the capability. The default sentence is built from
   * `label`, which only reads well when that label is a noun phrase.
   */
  lacksTooltip?: string
  /**
   * Shown when nobody has said whether the model has the capability. Defaults to
   * a sentence built from `label`.
   */
  unknownTooltip?: string
  /**
   * Filter-row policy for an unknown flag: the capability passes unless explicitly
   * "no" instead of requiring a verified "yes". Agentic only — it is a reliability
   * judgement, not a request-shape fact, and no provider advertises it, so a
   * strict filter would empty the cloud list. Same rule the preset gate applies
   * (`modelMeetsPresetRequirements` in `lib/presetModelFilter`).
   */
  unknownPassesFilter?: boolean
  /** Lucide icon. */
  icon: LucideIcon
}

export const CAPABILITIES: CapabilityDescriptor[] = [
  {
    key: 'vision',
    flag: 'supportsVision',
    label: 'Vision',
    tooltip: 'Can understand images you attach.',
    icon: Eye,
  },
  {
    key: 'reasoning',
    flag: 'supportsReasoning',
    label: 'Reasoning',
    tooltip: 'Thinks step-by-step before answering.',
    icon: Brain,
  },
  {
    key: 'tools',
    flag: 'supportsToolCalling',
    label: 'Tool calling',
    tooltip: 'Can call built-in and MCP tools / functions.',
    icon: Wrench,
  },
  {
    key: 'agentic',
    flag: 'supportsAgentic',
    label: 'Agentic',
    tooltip: 'Reliable at multi-step tool use: agent mode and MCP servers.',
    lacksTooltip: 'This model is not reliable at multi-step tool use.',
    unknownTooltip: "Not verified for multi-step tool use. Mark it in the model's capabilities.",
    unknownPassesFilter: true,
    icon: Bot,
  },
]

/** What is known about a capability: yes, no, or unknown (a question-mark badge). */
export type CapabilityState = 'yes' | 'no' | 'unknown'

/** A capability flag is tri-state: `true` = yes, `false` = no, `undefined` = unknown. */
export function capabilityState(
  model: CapabilityFlags | null | undefined,
  flag: keyof CapabilityFlags,
): CapabilityState {
  const value = model?.[flag]
  if (value === undefined) return 'unknown'
  return value ? 'yes' : 'no'
}

/**
 * User-toggled picker filters are AND: every selected capability must pass.
 * Per capability, an unknown flag passes only when the descriptor declares
 * `unknownPassesFilter` (agentic); the others require a verified "yes". An
 * absent model counts as unknown.
 */
export function modelPassesCapabilityFilters(
  model: CapabilityFlags | null | undefined,
  keys: Iterable<CapabilityKey>,
): boolean {
  for (const key of keys) {
    const descriptor = CAPABILITIES.find((c) => c.key === key)
    if (!descriptor) return false
    const value = model?.[descriptor.flag]
    const passes = descriptor.unknownPassesFilter ? value !== false : value === true
    if (!passes) return false
  }
  return true
}
