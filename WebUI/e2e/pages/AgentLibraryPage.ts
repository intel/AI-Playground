import { type Page, type Locator, test, expect } from '@playwright/test'
import { HarnessSettingsPage } from './HarnessSettingsPage'

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The tabs of the selected Agent's editor; Trial Run is one only on a narrow window. */
export type AgentLibraryTab = 'Steps' | 'Inferencing' | 'Attributes' | 'Schedules'

/**
 * Page object for the Agent Library overlay (`views/AgentLibrary.vue`), opened from the header's
 * "Open the Agent Library" button.
 */
export class AgentLibraryPage {
  /** The Harness choice of the selected Agent's Settings Template. */
  readonly harness: HarnessSettingsPage

  constructor(private readonly window: Page) {
    this.harness = new HarnessSettingsPage(window, {
      panel: () => this.tabPanel('Attributes'),
      show: () => this.showTab('Attributes'),
    })
  }

  private get library(): Locator {
    return this.window.getByRole('dialog', { name: 'Agent Library' })
  }

  async open(): Promise<void> {
    await test.step('Open the Agent Library', async () => {
      if (await this.library.isVisible().catch(() => false)) return
      // The header button, not the prompt bar's "Manage Agents…": the Classic bar has none.
      await this.window
        .getByRole('banner')
        .getByRole('button', { name: 'Open the Agent Library', exact: true })
        .click()
      await expect(this.library).toBeVisible({ timeout: 15_000 })
    })
  }

  async close(): Promise<void> {
    await this.library.getByRole('button', { name: 'Close Agent Library' }).click()
    await expect(this.library).toBeHidden()
  }

  tabPanel(tab: AgentLibraryTab): Locator {
    return this.library.getByRole('tabpanel', { name: tab, exact: true })
  }

  async showTab(tab: AgentLibraryTab): Promise<void> {
    await this.library
      .getByRole('tablist', { name: 'Agent editor' })
      .getByRole('tab', { name: tab, exact: true })
      .click()
    await expect(this.tabPanel(tab)).toBeVisible()
  }

  /** Select the Agent named `name`, creating it when the Library has none, and write its Steps. */
  async openOrCreateAgent(name: string, steps: string | readonly string[]): Promise<void> {
    await test.step(`Open the Agent "${name}"`, async () => {
      await this.open()
      const existing = this.library
        .getByRole('navigation', { name: 'Agents' })
        .getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}`) })
      if (await existing.count()) {
        await existing.first().click()
      } else {
        await this.library.getByRole('button', { name: 'New Agent' }).click()
        await this.library.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
      }
      await this.fillSteps(typeof steps === 'string' ? [steps] : steps)
    })
  }

  /** Write the selected Agent's Steps in order, adding each one it does not have yet. */
  async fillSteps(steps: readonly string[]): Promise<void> {
    // Steps are a tab, and a new Agent starts with none.
    await this.showTab('Steps')
    for (const [index, text] of steps.entries()) {
      const box = this.library.getByRole('textbox', { name: `Step ${index + 1} prompt` })
      if ((await box.count()) === 0) {
        await this.library.getByRole('button', { name: 'Add step', exact: true }).click()
      }
      await box.fill(text)
    }
  }

  /** Save the selected Agent's draft; a no-op when there is nothing unsaved. */
  async save(): Promise<void> {
    const save = this.library.getByRole('button', { name: 'Save', exact: true })
    if (await save.isEnabled()) await save.click()
    await expect(save).toBeDisabled({ timeout: 15_000 })
  }

  /** A saved one-Step Agent with "Can be started from a Channel" on. */
  async createStartableAgent(name: string, step: string): Promise<void> {
    await test.step(`Create the Agent "${name}", startable from a Channel`, async () => {
      await this.open()
      await this.library.getByRole('button', { name: 'New Agent' }).click()
      await this.library.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
      // Steps are a tab, and a new Agent starts with none.
      await this.showTab('Steps')
      const firstStep = this.library.getByRole('textbox', { name: 'Step 1 prompt' })
      if ((await firstStep.count()) === 0) {
        await this.library.getByRole('button', { name: 'Add step', exact: true }).click()
      }
      await firstStep.fill(step)
      await this.library.getByRole('button', { name: 'Save', exact: true }).click()
      const startable = this.library.getByRole('switch', { name: 'Can be started from a Channel' })
      await expect(startable).toBeEnabled({ timeout: 15_000 })
      await startable.click()
      await expect(startable).toBeChecked()
      await this.close()
    })
  }

  /** The Trial Run pane: beside the editor on a wide window, a tab of it on a narrow one. */
  get trialRun(): Locator {
    return this.library.getByRole('region', { name: 'Trial Run', exact: true })
  }

  /** The Trial Run's transcript. */
  get trialLog(): Locator {
    return this.library.getByRole('log', { name: 'Trial Run', exact: true })
  }

  get trialRunButton(): Locator {
    return this.trialRun.getByRole('button', { name: 'Run', exact: true })
  }

  get trialStopButton(): Locator {
    return this.trialRun.getByRole('button', { name: /^(Stop|Stopping…)$/ })
  }

  /** Start a Trial Run of the selected Agent and wait until it has started. */
  async startTrialRun(): Promise<void> {
    const tab = this.library.getByRole('tab', { name: 'Trial Run', exact: true })
    if (await tab.isVisible().catch(() => false)) await tab.click()
    await expect(this.trialRunButton).toBeEnabled({ timeout: 15_000 })
    await this.trialRunButton.click()
    await expect(this.trialStopButton).toBeVisible({ timeout: 60_000 })
  }
}
