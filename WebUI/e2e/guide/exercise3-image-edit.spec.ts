import { test, expect } from '../fixtures'
import type { AppDriver } from '../appDriver'
import { MainPage } from '../pages/MainPage'
import { guideProfile, guideStep, startGuideSession } from './guideProfile'

// Exercise 3 of the Getting Started guide: generate a 16:9 image, post it to Image Edit, then edit
// it three times by prompt, each edit starting from the previous result.

const TIGER_PROMPT = 'Image of a tiger walking on a path in a colorful rain forest.'
const EDITS = [
  'Add tropical birds and tropical flowers',
  'Make Tiger mechanical',
  'Change lighting to night tiki torches along the path',
]

/** Generate with the active preset, clearing a first-use model download. */
async function generate(app: AppDriver, prompt: string): Promise<void> {
  const before = await app.main.generatedImages.count()
  await app.main.submitGeneration(prompt)
  await app.resolveModelDownloadOrSkip('the models of this preset')
  await app.main.waitUntilIdle(MainPage.IMAGE_TIMEOUT)
  await app.main.assertNoGenerationError()
  await expect.poll(() => app.main.generatedImages.count()).toBeGreaterThan(before)
}

async function referenceSource(app: AppDriver): Promise<string | null> {
  await app.settings.open('Attributes')
  await expect(app.settings.referenceImage, 'the edit should have a source image').toBeVisible()
  const src = await app.settings.referenceImage.getAttribute('src')
  await app.settings.close()
  return src
}

test.describe('Getting Started — Exercise 3: iterate editing an image', { tag: '@guide' }, () => {
  test('a 16:9 image is posted to Image Edit and edited three times in a row', async ({
    app,
    window,
  }) => {
    test.setTimeout(90 * 60_000)
    const profile = guideProfile()

    await guideStep(window, 'Setup: install the backends', () => app.installAllBackends())

    await guideStep(window, '1. Click New Session in the left panel', () => startGuideSession(app))

    await guideStep(
      window,
      `2. Prompt mode Image Gen, ${profile.imagePreset} from the toolbar`,
      async () => {
        const offered = await app.main.selectPreset('Image Gen', profile.imagePreset)
        test.skip(!offered, `"${profile.imagePreset}" is not offered in this product mode`)
        await app.resetPresetDefaults()
      },
    )

    await guideStep(window, '3. Attributes tab: set the ratio to 16:9', async () => {
      await app.settings.open('Attributes')
      await app.settings.selectAspectRatio('16/9')
      await app.settings.close()
    })

    await guideStep(window, '4. Prompt the tiger in a colorful rain forest and generate', () =>
      generate(app, TIGER_PROMPT),
    )

    await guideStep(window, '5. Post the tiger image to Image Edit Mode', () =>
      app.main.postNewestResultToImageEdit(),
    )

    let source: string | null = null
    await guideStep(window, `6. Select ${profile.editPreset} from the toolbar`, async () => {
      const offered = await app.main.selectPreset('Image Edit', profile.editPreset)
      test.skip(!offered, `"${profile.editPreset}" is not offered in this product mode`)
      source = await referenceSource(app)
    })

    for (const [index, prompt] of EDITS.entries()) {
      await guideStep(window, `${7 + index}. Edit by prompt "${prompt}" and generate`, async () => {
        await generate(app, prompt)
        // The Session's newest image becomes the next edit's source.
        await app.settings.open('Attributes')
        await expect(app.settings.referenceImage).not.toHaveAttribute('src', source ?? '')
        await app.settings.close()
        source = await referenceSource(app)
      })
    }
  })
})
