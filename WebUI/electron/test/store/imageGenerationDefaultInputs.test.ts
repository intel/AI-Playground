import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// The default input fill against the real ComfyUI settings store: it writes only into
// the open Session's settings, and only for presets that take an image.

const fakePresets = await vi.hoisted(async () => {
  const { reactive } = await import('vue')
  return reactive({
    presets: [] as unknown[],
    activeVariantName: {} as Record<string, string>,
    activePresetWithVariant: null as unknown,
    getFirstVariantName: () => undefined,
  })
})

vi.mock('@/assets/js/store/comfyUiPresets', () => ({ useComfyUiPresets: () => ({}) }))
vi.mock('@/assets/js/store/demoMode', () => ({ useDemoMode: () => ({ enabled: false }) }))
vi.mock('@/assets/js/store/i18n', () => ({ useI18N: () => ({ state: {} }) }))
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report: vi.fn() }) }))

const backendState = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { info: ref([] as Array<Record<string, unknown>>) }
})

vi.mock('@/assets/js/store/backendServices', () => ({
  useBackendServices: () => ({
    get info() {
      return backendState.info.value
    },
  }),
}))
vi.mock('@/assets/js/projection/kernelProjection', () => ({
  connectKernelEventStream: () => ({ ready: Promise.resolve(), dispose: vi.fn() }),
}))
vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => fakePresets,
  presetRequiresUserPrompt: vi.fn(() => false),
}))
vi.mock('@/assets/js/store/ui', () => ({ useUIStore: () => ({}) }))
vi.mock('@/assets/js/store/imageGenerationUtils', () => ({
  getMissingComfyuiBackendModels: vi.fn(async () => []),
}))
vi.mock('@/assets/js/permissions/permissions', () => ({ requestDownload: vi.fn(async () => {}) }))
vi.mock('@/lib/utils', () => ({
  imageUrlToDataUri: vi.fn(async () => 'data:image/png;base64,AAAA'),
  saveImageToMediaInput: vi.fn(async () => 'aipg-media://media/input/copied.png'),
}))
vi.mock('@/assets/js/artifact/runArtifact', () => ({
  runArtifact: vi.fn(async () => ({ status: 'completed' })),
}))
vi.mock('@/assets/js/store/demoModeDefaults', () => ({
  getDemoModeInputImage: () => null,
  getDemoModeSketchInputImage: () => null,
  getDemoModeUpscaleInputImage: () => null,
}))

const imageInput = (nodeTitle: string, optional?: boolean) => ({
  nodeTitle,
  nodeInput: 'image',
  type: 'image',
  label: nodeTitle,
  defaultValue: '',
  optional,
})

const preset = (name: string, category: string, settings: unknown[]) => ({
  type: 'comfy',
  backend: 'comfyui',
  name,
  category,
  settings,
})

const editPreset = preset('Edit By Prompt', 'edit-images', [
  imageInput('Load Image'),
  imageInput('Reference', true),
])
const textVideo = preset('Text To Video', 'create-videos', [])
const imageGen = preset('Fast', 'create-images', [imageInput('Style Reference', true)])

type Values = { settings: Record<string, unknown>; inputs: Record<string, unknown> }

beforeEach(() => {
  setActivePinia(createPinia())
  fakePresets.activePresetWithVariant = null
  globalThis.window = {
    electronAPI: {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as Window & typeof globalThis
  globalThis.localStorage = {
    getItem: () => null,
    setItem: vi.fn(),
    removeItem: vi.fn(),
  } as unknown as Storage
})

const { useImageGenerationPresets } = await import('@/assets/js/store/imageGenerationPresets')

function bound() {
  const store = useImageGenerationPresets()
  const session: Record<string, Values> = {}
  const sentKeys = new Set<string>()
  store.bindSessionSettings({
    use: (key, defaults) => (session[key] ??= defaults),
    peek: (key) => session[key] ?? null,
    write: (key, values) => {
      session[key] = values
    },
    sent: (key) => sentKeys.has(key),
  })
  return { store, session, sentKeys }
}

const url = 'aipg-media://sessions/s1/files/fox.png'

describe('fillDefaultReference', () => {
  it("fills an edit preset's required image input inside the Session's settings", () => {
    fakePresets.activePresetWithVariant = editPreset
    const { store, session } = bound()
    store.loadSettingsForActivePreset()

    expect(store.defaultImageInputMode).toBe('imageEdit')
    expect(store.fillDefaultReference(url)).toBe(true)
    expect(session['Edit By Prompt'].inputs).toEqual({ 'Load Image.image': url })
    expect(store.comfyInputsPerPreset['Edit By Prompt']).toBeUndefined()
  })

  it('writes nothing while no Session holds the preset', () => {
    fakePresets.activePresetWithVariant = editPreset
    const store = useImageGenerationPresets()
    expect(store.fillDefaultReference(url)).toBe(false)
    expect(store.comfyInputsPerPreset).toEqual({})
  })

  it('leaves image-generation and text-only video presets alone', () => {
    const { store, session } = bound()
    for (const active of [imageGen, textVideo]) {
      fakePresets.activePresetWithVariant = active
      store.loadSettingsForActivePreset()
      expect(store.defaultImageInputMode).toBeNull()
      expect(store.fillDefaultReference(url)).toBe(false)
    }
    expect(session['Fast'].inputs).toEqual({})
  })

  it('records the Edit button as a pick for the mode it targets', async () => {
    const store = useImageGenerationPresets()
    await store.copyImageAsInputForMode(
      { id: 'i1', type: 'image', state: 'done', mode: 'imageGen', imageUrl: url, settings: {} },
      'imageEdit',
    )
    expect(store.inputPick?.mode).toBe('imageEdit')
  })
})

describe('the default-GPU seed of the ComfyUI session bag', () => {
  const a770 = { id: 'GPU.0', name: 'Intel Arc A770', selected: true, uuid: 'uuid-a770' }
  const b580 = { id: 'GPU.1', name: 'Intel Arc B580', selected: false, uuid: 'uuid-b580' }

  beforeEach(async () => {
    const { setStoredPreferredDevice } = await import('@/lib/preferredDevice')
    setStoredPreferredDevice({ name: 'Intel Arc B580', gpuDeviceId: null, uuid: 'uuid-b580' })
    backendState.info.value = [{ serviceName: 'comfyui-backend', devices: [a770, b580] }]
    fakePresets.activePresetWithVariant = imageGen
  })

  it('seeds a stored bag that never chose a device', () => {
    const { store, session } = bound()
    session[imageGen.name] = { settings: { seed: 1 }, inputs: {} }

    store.loadSettingsForActivePreset()

    expect(session[imageGen.name].settings.devices).toEqual({
      'comfyui-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
    })
  })

  it('still seeds a first-use bag from the defaults', () => {
    const { store, session } = bound()

    store.loadSettingsForActivePreset()

    expect(session[imageGen.name].settings.devices).toEqual({
      'comfyui-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
    })
  })

  it('leaves a bag that already has its own pick untouched', () => {
    const { store, session } = bound()
    const own = { 'comfyui-backend': { id: 'GPU.0', uuid: 'uuid-a770' } }
    session[imageGen.name] = { settings: { seed: 1, devices: own }, inputs: {} }

    store.loadSettingsForActivePreset()

    expect(session[imageGen.name].settings.devices).toEqual(own)
  })

  it('leaves a sent bag alone', () => {
    const { store, session, sentKeys } = bound()
    session[imageGen.name] = { settings: { seed: 1 }, inputs: {} }
    sentKeys.add(imageGen.name)

    store.loadSettingsForActivePreset()

    expect(session[imageGen.name].settings.devices).toBeUndefined()
  })
})
