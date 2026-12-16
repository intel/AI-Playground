import { afterEach, describe, expect, it } from 'vitest'
import {
  llmServerAcceptsImages,
  llmServerMtpArmed,
  localLlmOnGpu,
  setLlmServiceLookup,
} from '../../adapters/llmServerSnapshot.ts'

describe('llmServerMtpArmed', () => {
  afterEach(() => setLlmServiceLookup(() => undefined))

  it('reads the armed flag off the live OpenVINO service', () => {
    setLlmServiceLookup((serviceName) =>
      serviceName === 'openvino-backend'
        ? { get_info: () => ({ devices: [], ovmsMtpArmed: true }) }
        : undefined,
    )
    expect(llmServerMtpArmed('openVINO')).toBe(true)
  })

  it('is false when the service is missing or the launch was not armed', () => {
    expect(llmServerMtpArmed('openVINO')).toBe(false)
    setLlmServiceLookup(() => ({ get_info: () => ({ devices: [], ovmsMtpArmed: false }) }))
    expect(llmServerMtpArmed('openVINO')).toBe(false)
  })
})

describe('llmServerAcceptsImages', () => {
  afterEach(() => setLlmServiceLookup(() => undefined))

  const llamaCpp = (args: string[] | null) =>
    setLlmServiceLookup((serviceName) =>
      serviceName === 'llamacpp-backend'
        ? { get_info: () => ({ devices: [] }), llmServerArgs: () => args }
        : undefined,
    )

  it('takes images only when llama-server was launched with a projector', () => {
    llamaCpp(['-m', 'model.gguf', '--mmproj', 'mmproj.gguf'])
    expect(llmServerAcceptsImages('llamaCPP')).toBe(true)
    llamaCpp(['-m', 'model.gguf'])
    expect(llmServerAcceptsImages('llamaCPP')).toBe(false)
  })

  it('leaves the catalog standing before a launch, and for OpenVINO', () => {
    llamaCpp(null)
    expect(llmServerAcceptsImages('llamaCPP')).toBe(true)
    expect(llmServerAcceptsImages('openVINO')).toBe(true)
  })
})

describe('localLlmOnGpu', () => {
  afterEach(() => setLlmServiceLookup(() => undefined))

  const serving = (devices: Record<string, string | null>) =>
    setLlmServiceLookup((serviceName) =>
      serviceName in devices
        ? { get_info: () => ({ devices: [] }), llmServerDevice: () => devices[serviceName] }
        : undefined,
    )

  it('is true while either backend serves an LLM on a GPU or its default device', () => {
    serving({ 'llamacpp-backend': '1' })
    expect(localLlmOnGpu()).toBe(true)
    serving({ 'llamacpp-backend': '' })
    expect(localLlmOnGpu()).toBe(true)
    serving({ 'openvino-backend': 'AUTO' })
    expect(localLlmOnGpu()).toBe(true)
  })

  it('is false with no LLM server, or one on the CPU or NPU', () => {
    expect(localLlmOnGpu()).toBe(false)
    serving({ 'llamacpp-backend': null, 'openvino-backend': null })
    expect(localLlmOnGpu()).toBe(false)
    serving({ 'llamacpp-backend': 'cpu', 'openvino-backend': 'NPU' })
    expect(localLlmOnGpu()).toBe(false)
  })
})
