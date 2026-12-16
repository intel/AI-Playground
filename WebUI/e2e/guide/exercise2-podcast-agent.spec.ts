import { test, expect } from '../fixtures'
import { bringUpLanChat, lanAudio, openLocalWebChat } from '../localWebBrowser'
import { SessionSchedulesPage } from '../pages/SessionSchedulesPage'
import { skipIfTooHeavy } from '../hardware'
import {
  guideModel,
  inferencingTitle,
  setGuideInferencing,
  guideStep,
  startGuideSession,
} from './guideProfile'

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
    await guideStep(window, 'Setup: install the backends and a speech engine', async () => {
      await app.installAllBackends()
      await app.ensureSpeechBackendsInstalled()
    })

    await guideStep(
      window,
      '1. Channel pre-work: turn on Channels and set up LAN chat (for Telegram/Slack)',
      async () => {
        await bringUpLanChat(app, window, { port: LOCAL_WEB_PORT, password: LOCAL_WEB_PASSWORD })
        await app.shell.ensureSettingsClosed()
      },
    )

    await guideStep(
      window,
      `2a/2b/2c. Agent Maker: new Agent "${AGENT}" with the guide's four Steps`,
      async () => {
        await app.ensureAgentBoxMode()
        await app.library.openOrCreateAgent(AGENT, STEPS)
      },
    )

    await guideStep(
      window,
      `2b-i. Agent's Inferencing tab: ${inferencingTitle(guideModel())}`,
      async () => {
        await app.library.showTab('Inferencing')
        await setGuideInferencing(app, guideModel(), app.library.tabPanel('Inferencing'))
      },
    )

    await guideStep(window, '2. Save the Agent and close the Agent Maker', async () => {
      await app.library.save()
      await app.library.close()
    })

    const page = await guideStep(window, 'Open the LAN chat page, standing in for the phone', () =>
      openLocalWebChat(electronApp, BASE_URL, LOCAL_WEB_PASSWORD),
    )
    try {
      await guideStep(
        window,
        '3/3a. Run Session: New Session in the Session Panel, in Assistant mode',
        () => startGuideSession(app),
      )

      await guideStep(window, `3b. Prompt Toolbar: select the "${AGENT}" Agent`, async () => {
        expect(await app.main.pickAgent(AGENT), `"${AGENT}" should be in the picker`).toBe(true)
      })

      await guideStep(window, '3c. Prompt Toolbar: turn on Channels', () =>
        app.shell.makeOpenSessionReachable(),
      )

      await guideStep(window, '3d. Optional prompt: the kinds of tech news wanted', () =>
        app.main.promptInput.fill(FOCUS),
      )

      const audioBefore = await lanAudio(page).count()
      await guideStep(window, '3e/4. Click Run Agent and wait until the run is done', async () => {
        await app.main.runAgentButton.click()
        await app.waitForAgenticMediaTurn(RUN_TIMEOUT)
        await app.agent.assertNoTurnError()
      })

      await guideStep(window, '4. The audio podcast arrives on the Channel', async () => {
        await expect(
          lanAudio(page).nth(audioBefore),
          'the Agent should send its spoken podcast to the Channel',
        ).toBeVisible({ timeout: DELIVERY_TIMEOUT })
      })
    } finally {
      await page.close()
    }

    const schedules = new SessionSchedulesPage(window)
    try {
      await guideStep(window, '5. Schedule: add a daily Schedule for the Agent', async () => {
        await schedules.add(AGENT, 1, 'days')
        await expect(schedules.panel).toContainText('Every 1 days')
      })
    } finally {
      // A daily Schedule left in the e2e profile would fire in a later run.
      await guideStep(window, 'Cleanup: remove the Schedule', () =>
        schedules.removeIfPresent(AGENT),
      )
    }
  })
})
