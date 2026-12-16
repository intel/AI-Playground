import fs from 'fs'
import path from 'path'
import { type Locator, type Page, test, expect } from '@playwright/test'
import type { AppDriver } from '../appDriver'
import { type ChatBackend, LARGE_INTEL_CHAT_MODEL, LLAMACPP, OPENVINO } from '../chatBackend'
import { onLargeIntelMachine, onSmallGpu } from '../hardware'
import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'

// The exercises of the AI Playground 4.0 alpha Quick Start Guide (AIPG-Agent-Box-GettingStarted.pdf),
// driven the way the guide tells a user to. The guide targets an Intel Arc box; on a GPU known
// to be below 16 GB the same flows run on the models that fit there, so they still run at all.

/** A chat model (by its picker label) on its backend, with the window and token output it runs at. */
export type GuideInferencing = {
  backend: ChatBackend
  model: string
  contextSize: number
  maxTokens: number
}

export type GuideProfile = {
  name: string
  /** Exercise 1's Session, on Hermes. */
  hermes: GuideInferencing
  imagePreset: string
  editPreset: string
}

const AS_WRITTEN_MODEL: GuideInferencing = {
  backend: LLAMACPP,
  model: 'Qwen3.6-35B-A3B · UD-Q3_K_XL',
  contextSize: 132_000,
  maxTokens: 16_000,
}

const LARGE_INTEL_MODEL: GuideInferencing = {
  ...AS_WRITTEN_MODEL,
  backend: OPENVINO,
  model: LARGE_INTEL_CHAT_MODEL,
}

/** The guide's chat model: Qwen4-35B-A3B on OpenVINO on an Intel machine of 16 GB or more. */
export function guideModel(): GuideInferencing {
  return onLargeIntelMachine() ? LARGE_INTEL_MODEL : AS_WRITTEN_MODEL
}

const AS_WRITTEN: GuideProfile = {
  name: 'as written in the guide',
  hermes: AS_WRITTEN_MODEL,
  imagePreset: 'Pro 2 Image',
  editPreset: 'Edit by Prompt 2',
}

const LARGE_INTEL: GuideProfile = {
  ...AS_WRITTEN,
  name: 'Intel, 16 GB+',
  hermes: LARGE_INTEL_MODEL,
}

// Hermes needs a 64k window, beside which only the 4B fits under 16 GB (hermesDriver.ts).
const SMALL_GPU: GuideProfile = {
  name: 'small GPU',
  hermes: {
    backend: LLAMACPP,
    model: 'Qwen3.5-4B · Q4_K_M',
    contextSize: 65_536,
    maxTokens: 16_000,
  },
  imagePreset: 'Draft Image',
  editPreset: 'Dummy Edit (test)',
}

export function guideProfile(): GuideProfile {
  const profile = onSmallGpu() ? SMALL_GPU : onLargeIntelMachine() ? LARGE_INTEL : AS_WRITTEN
  test.info().annotations.push({
    type: 'guide-profile',
    description: `${profile.name}: ${profile.hermes.model} on Hermes, ${profile.imagePreset}, ${profile.editPreset}`,
  })
  return profile
}

/** Where the caller of the function asking was called from, read off the (source-mapped) stack. */
function callerLocation(): { file: string; line: number; column: number } | undefined {
  const frame = new Error().stack?.split('\n')[3]
  const match = frame?.match(/at (?:.*? \()?(.+?):(\d+):(\d+)\)?$/)
  return match ? { file: match[1], line: Number(match[2]), column: Number(match[3]) } : undefined
}

/**
 * A guide step, ending with a screenshot of every open window of the app, attached to the step,
 * whether it passed or not: a trace of an Electron app shows no UI. The step is located at its
 * line in the spec, not here, and is also a group in the Electron trace, which has no steps.
 */
export async function guideStep<T>(
  window: Page,
  title: string,
  body: () => Promise<T>,
): Promise<T> {
  const location = callerLocation()
  return test.step(
    title,
    async () => {
      const tracing = window.context().tracing
      const grouped = await tracing.group(title, { location }).then(
        () => true,
        () => false,
      )
      try {
        return await body()
      } finally {
        await screenshotEveryWindow(window, title)
        if (grouped) await tracing.groupEnd().catch(() => {})
      }
    },
    { location },
  )
}

async function screenshotEveryWindow(window: Page, title: string): Promise<void> {
  const open = window
    .context()
    .pages()
    .filter((page) => !page.isClosed())
  for (const [index, page] of open.entries()) {
    const shot = await page.screenshot().catch(() => undefined)
    if (!shot) continue
    const name = open.length > 1 ? `${title} (window ${index + 1})` : title
    await test.info().attach(name, { body: shot, contentType: 'image/png' })
  }
}

/** "Click New Session from Session Panel", and let its switch to Assistant land. */
export async function startGuideSession(app: AppDriver): Promise<void> {
  await app.shell.ensureSettingsClosed()
  await app.shell.startNewSession()
  await expect(app.main.assistantResponses).toHaveCount(0)
  await expect(app.main.activePresetIndicator(HARNESS_CHAT_PRESET)).toBeVisible({
    timeout: 30_000,
  })
}

/** The guide's Inferencing settings, as a step title. */
export function inferencingTitle(inferencing: GuideInferencing): string {
  return (
    `${inferencing.backend.name}, ${inferencing.model}, Arc GPU, ${inferencing.contextSize} context, ` +
    `${inferencing.maxTokens} output tokens`
  )
}

/**
 * The guide's Inferencing tab: the backend, the model, the Arc GPU, its context and token output.
 * In the open Session's tab by default, or in `panel` (an Agent's, in the Agent Library). Returns
 * the context size the tab settled on.
 */
export async function setGuideInferencing(
  app: AppDriver,
  inferencing: GuideInferencing,
  panel?: Locator,
): Promise<number> {
  const offered = await app.settings.availableBackends(panel)
  if (offered.length > 0) {
    const { label, name } = inferencing.backend
    expect(offered, `the guide runs on ${name}`).toContain(label)
    await app.settings.selectBackend(label, panel)
  }
  await app.settings.selectModel(inferencing.model, panel)
  if (!(await app.settings.selectDeviceContaining('Arc', panel))) {
    test.info().annotations.push({ type: 'device', description: 'no Arc GPU; default device' })
  }
  const sized = await app.settings.setContextSize(inferencing.contextSize, panel)
  if (!sized && inferencing.backend === OPENVINO) {
    // OpenVINO on a GPU sizes its KV cache dynamically and shows no Context Size.
    test.info().annotations.push({ type: 'context-size', description: 'dynamic (OpenVINO GPU)' })
    await app.settings.setMaxTokens(inferencing.maxTokens, panel)
    return inferencing.contextSize
  }
  expect(sized).toBe(true)
  const context = await app.settings.contextSize(panel)
  test.info().annotations.push({ type: 'context-size', description: String(context) })
  await app.settings.setMaxTokens(inferencing.maxTokens, panel)
  return context
}

/** Every file under `dir` (recursively) whose extension is one of `extensions`. */
export function filesIn(dir: string, extensions: readonly string[]): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => extensions.includes(path.extname(file).toLowerCase()))
}
