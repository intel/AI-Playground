import { test, expect } from '../fixtures'
import type { AppDriver } from '../appDriver'
import { MainPage } from '../pages/MainPage'
import { guideProfile, startGuideSession } from './guideProfile'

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
  test('a 16:9 image is posted to Image Edit and edited three times in a row', async ({ app }) => {
    test.setTimeout(90 * 60_000)
    const profile = guideProfile()

    await app.installAllBackends()
    await startGuideSession(app)

    await test.step(`Image Gen with ${profile.imagePreset}, 16:9`, async () => {
      const offered = await app.main.selectPreset('Image Gen', profile.imagePreset)
      test.skip(!offered, `"${profile.imagePreset}" is not offered in this product mode`)
      await app.resetPresetDefaults()
      await app.settings.open('Attributes')
      await app.settings.selectAspectRatio('16/9')
      await app.settings.close()
    })

    await test.step('Generate the tiger', () => generate(app, TIGER_PROMPT))

    await test.step(`Post it to Image Edit Mode and pick ${profile.editPreset}`, async () => {
      await app.main.postNewestResultToImageEdit()
      const offered = await app.main.selectPreset('Image Edit', profile.editPreset)
      test.skip(!offered, `"${profile.editPreset}" is not offered in this product mode`)
    })

    let source = await referenceSource(app)
    for (const prompt of EDITS) {
      await test.step(`Edit: "${prompt}"`, async () => {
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
