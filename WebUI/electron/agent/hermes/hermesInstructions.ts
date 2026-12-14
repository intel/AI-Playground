import type { SkillSource } from '../piCustomTools.ts'
import { circumstancesSection } from '../promptCircumstances.ts'

const HERMES_TOOLS_NOTE =
  "AI Playground's own tools are available as MCP tools of the `aipg` server. Media they " +
  'create is saved into the working directory and shown to the user; give the user the links ' +
  'their results list for the saved files.'

// Hermes' own prompt offers its scratch directory for "temporary files", and models have saved
// the page the user asked for there, where Hermes prunes it after a day idle.
const HERMES_WORKSPACE_NOTE =
  "The working directory is the user's Workspace. Save every file the user asks for there, " +
  'never in the scratch directory, which is only for intermediate files and gets pruned.'

/** Hermes has no Pi skill loader, so a capability's workflow notes ride in the instructions. */
function skillsSection(skills: SkillSource[]): string {
  if (skills.length === 0) return ''
  return [
    '# AI Playground skills',
    ...skills.map((skill) => `## ${skill.name}\n${skill.description}\n\n${skill.body}`),
  ].join('\n\n')
}

export function hermesInstructions(run: {
  presetInstructions?: string
  hasAipgTools: boolean
  fileTools: boolean
  skills: SkillSource[]
  now: Date
  contextWindow: number
}): string {
  return [
    run.presetInstructions,
    run.fileTools ? HERMES_WORKSPACE_NOTE : '',
    run.hasAipgTools ? HERMES_TOOLS_NOTE : '',
    skillsSection(run.skills),
    circumstancesSection(run.now, run.contextWindow),
  ]
    .filter(Boolean)
    .join('\n\n')
}
