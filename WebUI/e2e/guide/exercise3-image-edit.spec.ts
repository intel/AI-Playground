import type { Page } from '@playwright/test'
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

/** The `src` of every generated result in the Viewport, oldest first. */
function resultSources(app: AppDriver): Promise<string[]> {
  return app.main.generatedImages.evaluateAll((images) =>
    images.map((image) => (image as HTMLImageElement).src),
  )
}

/**
 * Which of `candidates` the reference image shows, compared by pixels so a fitted or imported
 * copy still matches its original; -1 when none is close. Edits resemble their source, so the
 * nearest one is what counts, not merely a close one.
 */
function nearestImage(page: Page, reference: string, candidates: string[]): Promise<number> {
  return page.evaluate(
    async ([reference, candidates]) => {
      const SIZE = 32
      const pixels = async (src: string) => {
        const image = new Image()
        image.crossOrigin = 'anonymous'
        image.src = src
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = SIZE
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0, SIZE, SIZE)
        return context.getImageData(0, 0, SIZE, SIZE).data
      }
      const target = await pixels(reference)
      const distances = await Promise.all(
        candidates.map(async (src) => {
          const other = await pixels(src)
          let sum = 0
          for (let i = 0; i < target.length; i++) sum += Math.abs(target[i] - other[i])
          return sum / target.length
        }),
      )
      const best = Math.min(...distances)
      return best < 24 ? distances.lastIndexOf(best) : -1
    },
    [reference, candidates] as const,
  )
}

/** Assert the Image Edit reference shows the newest generated result. */
async function expectReferenceIsNewestResult(app: AppDriver, page: Page, message: string) {
  const results = await resultSources(app)
  await app.settings.open('Attributes')
  await expect(app.settings.referenceImage, 'the edit should have a source image').toBeVisible()
  await expect
    .poll(
      async () => {
        const reference = await app.settings.referenceImage.evaluate(
          (image) => (image as HTMLImageElement).src,
        )
        return nearestImage(page, reference, results)
      },
      { message },
    )
    .toBe(results.length - 1)
  await app.settings.close()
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

    await guideStep(window, `6. Select ${profile.editPreset} from the toolbar`, async () => {
      const offered = await app.main.selectPreset('Image Edit', profile.editPreset)
      test.skip(!offered, `"${profile.editPreset}" is not offered in this product mode`)
      await expectReferenceIsNewestResult(
        app,
        window,
        'the edit should start from the posted tiger',
      )
    })

    for (const [index, prompt] of EDITS.entries()) {
      await guideStep(window, `${7 + index}. Edit by prompt "${prompt}" and generate`, async () => {
        await generate(app, prompt)
        await expectReferenceIsNewestResult(
          app,
          window,
          'the next edit should start from the result just generated',
        )
      })
    }
  })
})
