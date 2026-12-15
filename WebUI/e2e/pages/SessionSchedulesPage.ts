import { type Locator, type Page, test, expect } from '@playwright/test'

export type ScheduleUnit = 'minutes' | 'hours' | 'days' | 'weeks'

/**
 * The open Session's Agent Schedules tab (SessionAgentSchedules.vue) and its "Schedule an
 * agent" dialog (TaskScheduleDialog.vue).
 */
export class SessionSchedulesPage {
  constructor(private readonly page: Page) {}

  get panel(): Locator {
    return this.page.getByRole('tabpanel', { name: 'Agent Schedules' })
  }

  /** Titled "Schedule an agent" until an Agent is picked, then "Schedule <agent>". */
  private get dialog(): Locator {
    return this.page.getByRole('dialog', { name: /^Schedule / })
  }

  async open(): Promise<void> {
    await this.page
      .getByRole('tablist', { name: 'Session' })
      .getByRole('tab', { name: 'Agent Schedules' })
      .click()
    await expect(this.panel).toBeVisible()
  }

  /** The switch of `agent`'s schedule in this Session, checked while it is active. */
  activeSwitch(agent: string): Locator {
    return this.panel.getByRole('switch', { name: `Run ${agent} on schedule`, exact: true })
  }

  /** Schedule the saved Agent `agent` in the open Session, every `every` `unit`. */
  async add(agent: string, every: number, unit: ScheduleUnit): Promise<void> {
    await test.step(`Schedule "${agent}" every ${every} ${unit}`, async () => {
      await this.open()
      await this.panel.getByRole('button', { name: 'Add schedule', exact: true }).click()
      await expect(this.dialog).toBeVisible()
      await this.dialog.getByLabel('Agent', { exact: true }).selectOption({ label: agent })
      await this.dialog.getByLabel('Interval', { exact: true }).fill(String(every))
      await this.dialog.getByLabel('Interval unit', { exact: true }).selectOption(unit)
      await this.dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(this.dialog).toBeHidden()
      await expect(this.activeSwitch(agent)).toHaveAttribute('aria-checked', 'true')
    })
  }

  /** Remove `agent`'s schedule from the open Session. */
  async remove(agent: string): Promise<void> {
    await this.open()
    await this.panel
      .getByRole('button', { name: `Remove schedule of ${agent}`, exact: true })
      .click()
    await expect(this.activeSwitch(agent)).toHaveCount(0)
  }

  /** Remove `agent`'s schedule when there is one, e.g. after an `add` that failed part-way. */
  async removeIfPresent(agent: string): Promise<void> {
    if (await this.dialog.isVisible()) {
      await this.page.keyboard.press('Escape')
      await expect(this.dialog).toBeHidden()
    }
    await this.open()
    const removeButton = this.panel.getByRole('button', {
      name: `Remove schedule of ${agent}`,
      exact: true,
    })
    if ((await removeButton.count()) === 0) return
    await this.remove(agent)
  }
}
