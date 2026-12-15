import { type Locator, type Page, expect } from '@playwright/test'
import { sessionTabPanel, setRekaToggle, showSessionTab } from './uiControls'

/** Built-in tool rows, by accessible name (SettingsBuiltinTools.vue `allBuiltinTools`). */
const BUILTIN_TOOLS = [
  'Generate media',
  'Transform image',
  'Visualize detections',
  'Capture screenshot',
  'Browse the web',
] as const

/** Preset-backed tools that expose per-workflow switches inside a collapsible. */
const WORKFLOW_TOOLS = ['Generate media', 'Transform image'] as const

/**
 * The two speech tools are children of a collapsible "Speech" group, not top-level
 * rows. reka unmounts collapsed content, so their switches only exist once the group
 * is expanded.
 */
const SPEECH_TOOLS = ['Text To Speech', 'Speech To Text'] as const

/**
 * The Attributes tab's tool selection: a chat preset's "Built-in tools" panel, or the Media
 * tools slice under Assistant's Media generation capability, which has no master switch.
 * Settings outlive a run, so the selection is enforced, not assumed.
 */
export class ToolSettingsPage {
  constructor(private readonly page: Page) {}

  private get region(): Locator {
    return sessionTabPanel(this.page, 'Attributes')
  }

  /** The chat presets' "Built-in tools" master switch (absent in the Media tools slice). */
  private get builtinMasterToggle(): Locator {
    return this.region.getByRole('checkbox', { name: 'Built-in tools', exact: true })
  }

  /** The chat presets' "MCP tools" master switch. */
  private get mcpMasterToggle(): Locator {
    return this.region.getByRole('checkbox', { name: 'MCP tools', exact: true })
  }

  private toolToggle(name: string): Locator {
    return this.region.getByRole('checkbox', { name, exact: true })
  }

  private workflowGroup(toolName: string): Locator {
    return this.region.getByRole('group', { name: `${toolName} workflows`, exact: true })
  }

  /**
   * The "Media specialist agent" switch: on, the agent sees one `media` tool backed by the
   * nested specialist; off, it sees `generateImage` and `editImage` directly.
   */
  async setMediaSpecialist(enabled: boolean): Promise<void> {
    await showSessionTab(this.page, 'Attributes')
    await setRekaToggle(
      this.region.getByRole('checkbox', { name: 'Media specialist agent', exact: true }),
      enabled,
    )
  }

  /** True when a tool selection is shown (on chat presets, only for a tool-calling model). */
  async isAvailable(): Promise<boolean> {
    await showSessionTab(this.page, 'Attributes')
    return this.toolToggle('Generate media')
      .isVisible()
      .catch(() => false)
  }

  /** Expand a collapsible (reka unmounts its content while closed). */
  private async expand(trigger: Locator, content: Locator): Promise<void> {
    if (await content.isVisible().catch(() => false)) return
    if (!(await trigger.isVisible().catch(() => false))) return
    // Disabled while its tool is off; clicking would wait out the timeout.
    if (await trigger.isDisabled()) return
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
    await content.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
  }

  private async setSpeechTools(enabled: boolean): Promise<void> {
    await this.expand(
      this.region.getByRole('button', { name: 'Speech tools', exact: true }),
      this.region.getByRole('switch', { name: SPEECH_TOOLS[0], exact: true }),
    )
    for (const name of SPEECH_TOOLS) {
      const toggle = this.region.getByRole('switch', { name, exact: true })
      if (!(await toggle.isVisible().catch(() => false))) continue
      await setRekaToggle(toggle, enabled)
    }
  }

  /** Re-enable every workflow of a tool (undo any prior trimming). */
  private async enableAllWorkflows(toolName: string): Promise<void> {
    const group = this.workflowGroup(toolName)
    await this.expand(
      this.region.getByRole('button', { name: `${toolName} workflows`, exact: true }),
      group,
    )
    const switches = group.getByRole('switch')
    const count = await switches.count()
    for (let i = 0; i < count; i++) {
      await setRekaToggle(switches.nth(i), true)
    }
  }

  /**
   * Leave exactly `keep` on among the media workflows, every other one off, so a test's
   * media catalog holds only the presets it needs. A tool left with none drops out.
   * Fails when a kept preset is not listed. Returns false when no tool selection is shown.
   */
  async useOnlyWorkflows(keep: readonly string[]): Promise<boolean> {
    if (!(await this.isAvailable())) return false
    const listed: string[] = []
    for (const toolName of WORKFLOW_TOOLS) {
      const parent = this.toolToggle(toolName)
      if ((await parent.isVisible().catch(() => false)) && (await parent.isEnabled())) {
        await setRekaToggle(parent, true)
      }
      const group = this.workflowGroup(toolName)
      await this.expand(
        this.region.getByRole('button', { name: `${toolName} workflows`, exact: true }),
        group,
      )
      for (const toggle of await group.getByRole('switch').all()) {
        const name = (await toggle.getAttribute('aria-label')) ?? ''
        listed.push(name)
        await setRekaToggle(toggle, keep.includes(name))
      }
    }
    expect(
      keep.filter((name) => !listed.includes(name)),
      'every kept workflow should be listed',
    ).toEqual([])
    return true
  }

  /** Make `workflow` its slot's default, the preset a call that names none runs. */
  async setDefaultWorkflow(
    toolName: (typeof WORKFLOW_TOOLS)[number],
    workflow: string,
  ): Promise<void> {
    await this.expand(
      this.region.getByRole('button', { name: `${toolName} workflows`, exact: true }),
      this.workflowGroup(toolName),
    )
    const radio = this.workflowGroup(toolName).getByRole('radio', {
      name: `Default: ${workflow}`,
      exact: true,
    })
    if ((await radio.getAttribute('aria-checked')) !== 'true') await radio.click()
    await expect(radio).toHaveAttribute('aria-checked', 'true')
  }

  /**
   * App defaults: every shown tool on except Capture screenshot, MCP on where the
   * preset has the switch, and every workflow re-enabled. Returns false when no tool
   * selection is shown.
   */
  async applyDefaultTools(): Promise<boolean> {
    if (!(await this.isAvailable())) return false
    if (await this.builtinMasterToggle.isVisible().catch(() => false)) {
      await setRekaToggle(this.builtinMasterToggle, true)
    }
    if (await this.mcpMasterToggle.isVisible().catch(() => false)) {
      await setRekaToggle(this.mcpMasterToggle, true)
    }
    for (const name of BUILTIN_TOOLS) {
      const toggle = this.toolToggle(name)
      if (!(await toggle.isVisible().catch(() => false))) continue
      await setRekaToggle(toggle, name !== 'Capture screenshot')
    }
    await this.setSpeechTools(true)
    for (const toolName of WORKFLOW_TOOLS) {
      await this.enableAllWorkflows(toolName)
    }
    return true
  }
}
