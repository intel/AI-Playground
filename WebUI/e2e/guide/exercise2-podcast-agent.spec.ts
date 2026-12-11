import { test, expect } from '../fixtures'
import { bringUpLanChat, lanAudio, openLocalWebChat } from '../localWebBrowser'
import { SessionSchedulesPage } from '../pages/SessionSchedulesPage'
import { skipIfTooHeavy } from '../hardware'
import { GUIDE_MODEL, setGuideInferencing, startGuideSession } from './guideProfile'

// Exercise 2 of the Getting Started guide: an Agent made in the Agent Maker researches the day's
// tech news, rewrites it as a podcast, speaks it and sends the audio to a Channel, then gets a
// Schedule. The guide sets up Telegram or Slack; LAN chat is the Channel here, because it needs
// no bot credentials and goes through the same pipeline. Below 16 GB of GPU memory no model both
// fits and carries the four Steps through, so it runs on the guide's own model or not at all.

const LOCAL_WEB_PORT = 8770
const LOCAL_WEB_PASSWORD = 'lizard-e2e-pw'
const BASE_URL = `http://127.0.0.1:${LOCAL_WEB_PORT}`

const AGENT = 'Daily Tech News'
const STEPS = [
  'Go to web and find the latest technology news for today, and write up a highly detailed ' +
    'summary of 5 tops stories',
  'Organize the stories into any logical sub topics, then rewrite the news in the style of a ' +
    'tech podcaster. Summarize each into 2 sentences',
  'Generate an audio file from this written podcast',
  'Send me this podcast to my Home Agent channel',
]
// The guide's optional Start Prompt.
const FOCUS = 'Focus on AI hardware and PC news.'

const RUN_TIMEOUT = 60 * 60_000
const DELIVERY_TIMEOUT = 5 * 60_000

test.describe('Getting Started — Exercise 2: remote news podcast agent', { tag: '@guide' }, () => {
  skipIfTooHeavy('The podcast Agent')

  test('the Daily Tech News Agent sends its podcast to a Channel, then runs on a Schedule', async ({
    app,
    window,
    electronApp,
  }) => {
    test.setTimeout(120 * 60_000)

    // "Generate an audio file" needs a speech engine, which installAllBackends leaves out. Its
    // wizard visit switches Channels off, so it comes before the Channel is brought up.
    await app.installAllBackends()
    await app.ensureSpeechBackendsInstalled()
    await test.step('Channel pre-work: Channels on, with a verified Channel', () =>
      bringUpLanChat(app, window, { port: LOCAL_WEB_PORT, password: LOCAL_WEB_PASSWORD }))
    await app.shell.ensureSettingsClosed()
    await app.ensureAgentBoxMode()

    await test.step(`Agent Maker: "${AGENT}" with the guide's four Steps`, async () => {
      await app.library.openOrCreateAgent(AGENT, STEPS)
      await app.library.showTab('Inferencing')
      await setGuideInferencing(app, GUIDE_MODEL, app.library.tabPanel('Inferencing'))
      await app.library.save()
      await app.library.close()
    })

    const page = await openLocalWebChat(electronApp, BASE_URL, LOCAL_WEB_PASSWORD)
    try {
      await startGuideSession(app)

      await test.step('Pick the Agent and turn on Channels from the Prompt Toolbar', async () => {
        expect(await app.main.pickAgent(AGENT), `"${AGENT}" should be in the picker`).toBe(true)
        await app.shell.makeOpenSessionReachable()
        await app.main.promptInput.fill(FOCUS)
      })

      const audioBefore = await lanAudio(page).count()
      await test.step('Run Agent and wait for the podcast', async () => {
        await app.main.runAgentButton.click()
        await app.waitForAgenticMediaTurn(RUN_TIMEOUT)
        await app.agent.assertNoTurnError()
      })

      await test.step('The podcast arrives on the Channel as audio', async () => {
        await expect(
          lanAudio(page).nth(audioBefore),
          'the Agent should send its spoken podcast to the Channel',
        ).toBeVisible({ timeout: DELIVERY_TIMEOUT })
      })
    } finally {
      await page.close()
    }

    const schedules = new SessionSchedulesPage(window)
    await schedules.add(AGENT, 1, 'days')
    await expect(schedules.panel).toContainText('Every 1 days')
    // A daily Schedule left in the e2e profile would fire in a later run.
    await schedules.remove(AGENT)
  })
})
