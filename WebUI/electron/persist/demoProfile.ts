import z from 'zod'
import fs from 'node:fs'
import path from 'node:path'

const SamplePromptSchema = z.object({
  title: z.string(),
  description: z.string(),
  prompt: z.string(),
  mode: z.enum(['chat', 'imageGen', 'imageEdit', 'video']),
  presetName: z.string().optional(),
})

const SettingOverrideSchema = z.object({
  defaultValue: z.unknown().optional(),
  modifiable: z.boolean().optional(),
  displayed: z.boolean().optional(),
})

/** Per preset, per setting label: applied to the preset files only while Shared Use guidance is on. */
const PresetOverridesSchema = z.record(
  z.string(),
  z.object({ settings: z.record(z.string(), SettingOverrideSchema).default({}) }),
)

export type DemoPresetOverrides = z.infer<typeof PresetOverridesSchema>

export const DemoProfileSchema = z.object({
  defaults: z.object({
    chatPreset: z.string(),
    chatModel: z.string(),
    imageGenPreset: z.string().optional(),
    imageEditPreset: z.string().optional(),
  }),
  inputImage: z.string().nullable().default(null),
  samplePrompts: z.array(SamplePromptSchema).default([]),
  enabledModes: z
    .array(z.enum(['chat', 'imageGen', 'imageEdit', 'video']))
    .default(['chat', 'imageGen', 'imageEdit', 'video']),
  notificationDotButtons: z.array(z.string()).default([]),
  presetOverrides: PresetOverridesSchema.default({}),
})

export type DemoProfile = z.infer<typeof DemoProfileSchema>

const MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/**
 * Loads and validates _profile.json from the mode-specific demo directory.
 * If `inputImage` is specified, resolves it from the mode dir first, then the
 * base dir, reads the file, and converts to a data URI.
 * Returns null if _profile.json doesn't exist (logs a warning).
 * Throws on malformed JSON or schema validation failure.
 */
export function loadDemoProfile(
  modeDemoDir: string,
  baseDemoDir: string,
  logger?: { warn: (msg: string, tag: string) => void },
): DemoProfile | null {
  const profilePath = path.join(modeDemoDir, '_profile.json')

  if (!fs.existsSync(profilePath)) {
    logger?.warn(`Demo mode enabled but no _profile.json found at ${profilePath}`, 'demo-profile')
    return null
  }

  const raw = JSON.parse(fs.readFileSync(profilePath, { encoding: 'utf-8' }))
  const profile = DemoProfileSchema.parse(raw)

  if (profile.inputImage) {
    const modeImagePath = path.join(modeDemoDir, profile.inputImage)
    const baseImagePath = path.join(baseDemoDir, profile.inputImage)
    const imagePath = fs.existsSync(modeImagePath) ? modeImagePath : baseImagePath

    if (!fs.existsSync(imagePath)) {
      throw new Error(
        `Demo profile references inputImage "${profile.inputImage}" but file not found in ${modeDemoDir} or ${baseDemoDir}`,
      )
    }
    const ext = path.extname(imagePath).toLowerCase()
    const mime = MIME_TYPES[ext]
    if (!mime) {
      throw new Error(
        `Demo profile inputImage "${profile.inputImage}" has unsupported extension "${ext}"`,
      )
    }
    const data = fs.readFileSync(imagePath)
    profile.inputImage = `data:${mime};base64,${data.toString('base64')}`
  }

  return profile
}

/** The demo profile of a product mode, falling back to the base demo dir; null when it fails. */
export function loadModeDemoProfile(
  modesDir: string,
  mode: string,
  logger: { warn: (msg: string, tag: string) => void; error: (msg: string, tag: string) => void },
): DemoProfile | null {
  try {
    return loadDemoProfile(
      path.join(modesDir, mode, 'demo'),
      path.join(modesDir, 'base', 'demo'),
      logger,
    )
  } catch (e) {
    logger.error(`Failed to load demo profile: ${e}`, 'demo-profile')
    return null
  }
}
