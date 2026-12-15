// Pure core of the comfy tool-call repair (see tools/comfyUi.ts /
// tools/comfyUiImageEdit.ts for the renderer wrappers). The workflow lists and
// the resolved default live in renderer state, so they travel as data — which
// also lets the main-process turn engine run the same repair with the lists
// shipped on the turn request.

export type WorkflowRepairData = {
  /** Every enabled workflow name the tool accepts. */
  names: string[]
  /**
   * The resolved default workflow name (user preference, initial preset, first
   * available — the wrapper owns the full fallback chain). Applied verbatim.
   */
  defaultWorkflow: string
}

/**
 * Coerce a malformed `workflow` field, or return null when the input needs no
 * repair — or must not be repaired. A missing/blank/non-string `workflow` is
 * filled with the default. A named workflow that is unknown but near-matches an
 * enabled one (case, whitespace, a "(image)" suffix) is repaired to that name, never to the default.
 * Any other named workflow returns null: the validation error then reaches the
 * model (with the valid names listed), so it retries with a workflow the user
 * actually asked for instead of silently running the default. `rawInput` is the
 * model's tool-call input as a JSON string; the return value is the repaired
 * JSON string. Shared by the create and edit repairs — they differ only in the
 * workflow data they pass.
 */
export function repairWorkflowToolInput(rawInput: string, data: WorkflowRepairData): string | null {
  if (data.names.length === 0) return null
  let obj: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(rawInput || '{}')
    obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    obj = {}
  }
  if (typeof obj.workflow === 'string' && data.names.includes(obj.workflow)) return null
  if (typeof obj.workflow === 'string' && obj.workflow.trim() !== '') {
    const match = offeredWorkflowName(obj.workflow, data.names)
    if (!match) return null
    obj.workflow = match
    return JSON.stringify(obj)
  }
  obj.workflow = data.defaultWorkflow
  return JSON.stringify(obj)
}

/** The longest of `names` that `text` names as a whole phrase, ignoring case. */
export function presetNamedIn(text: string, names: readonly string[]): string | undefined {
  const escape = (name: string) => name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...names]
    .sort((a, b) => b.length - a.length)
    .find((name) => new RegExp(`(^|\\W)${escape(name)}($|\\W)`, 'i').test(text))
}

/** `workflow` as one of `offered`, ignoring case and the "(image)"-style suffix tool descriptions list. */
export function offeredWorkflowName(
  workflow: string,
  offered: readonly string[],
): string | undefined {
  const key = (name: string) => name.trim().toLowerCase()
  for (const candidate of [workflow, workflow.replace(/\s*\([^()]*\)\s*$/, '')]) {
    const match = offered.find((name) => key(name) === key(candidate))
    if (match) return match
  }
  return undefined
}

/**
 * The workflow a call should run instead of the model's, or undefined to keep it. The preset the
 * user's prompt names beats an empty workflow, one not offered, and the default — which the schema
 * tells the model to fall back on, so a model that missed the name picks it. Any other offered
 * preset is the model's choice.
 */
export function workflowForCall(
  workflow: unknown,
  prompt: string,
  offered: readonly string[],
  defaultWorkflow: string | undefined,
): string | undefined {
  const given =
    typeof workflow === 'string' && workflow.trim() !== ''
      ? offeredWorkflowName(workflow, offered)
      : undefined
  const named = prompt ? presetNamedIn(prompt, offered) : undefined
  const chosen = named && (!given || given === defaultWorkflow) ? named : given
  return chosen !== workflow ? chosen : undefined
}
