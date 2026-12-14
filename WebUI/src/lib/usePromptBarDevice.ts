import { computed } from 'vue'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useBackendServices } from '@/assets/js/store/backendServices'
import {
  backendToService as comfyBackendToService,
  useImageGenerationPresets,
} from '@/assets/js/store/imageGenerationPresets'
import type { Preset } from '@/assets/js/store/presets'
import { useSpeechToText } from '@/assets/js/store/speechToText'
import { backendToService, useTextInference } from '@/assets/js/store/textInference'
import { useTextToSpeech } from '@/assets/js/store/textToSpeech'
import { deviceMatchesAllowedPrefixes, useWorkflowDevices } from '@/assets/js/workflowDevices'
import { OVMS_STT_DEVICE_KEY, OVMS_TTS_DEVICE_KEY, resolveSessionDevice } from '@/lib/deviceChoice'

export type PromptBarDeviceTarget = {
  /** Which settings tab owns the pick — the chat one carries extra switch gates. */
  kind: 'chat' | 'speech' | 'media'
  /** Devices the menu may offer; prefix-filtered where the engine restricts them. */
  devices: InferenceDevice[]
  /** What the chip shows: resolved on the service's full list, like DeviceSelector. */
  current: InferenceDevice | undefined
  /** A Session-owned pick, applied at its next turn / run / use. */
  pick: (device: InferenceDevice) => void
}

/**
 * The device the prompt bar's chip shows and switches: the same target the active
 * preset's Inferencing tab offers, so the two can never disagree. Undefined when
 * the preset has no device pick at all — external speech, the in-process upscale
 * variant, or an engine whose service is not set up.
 */
export function usePromptBarDevice(getPreset: () => Preset | null) {
  const agentTasks = useAgentTasks()
  const backendServices = useBackendServices()
  const imageGeneration = useImageGenerationPresets()
  const speechToText = useSpeechToText()
  const textInference = useTextInference()
  const textToSpeech = useTextToSpeech()
  const { presetRequiresOvms, usesInProcessOpenVINO, openvinoImageGenDevicePrefixes } =
    useWorkflowDevices()

  const target = computed<PromptBarDeviceTarget | undefined>(() => {
    const preset = getPreset()
    if (!preset) return undefined
    const infoOf = (service: BackendServiceName) =>
      backendServices.info.find((s) => s.serviceName === service)

    if (preset.type === 'comfy') {
      // The in-process upscale variant runs inside ComfyUI: its device is a workflow input.
      if (usesInProcessOpenVINO.value) return undefined
      // OVMS-backed workflows call the image API served by openvino-backend, so its
      // (prefix-restricted) device list is the one to pick from.
      const service = presetRequiresOvms.value
        ? 'openvino-backend'
        : comfyBackendToService[imageGeneration.backend]
      const all = infoOf(service)?.devices ?? []
      const devices =
        service === 'openvino-backend'
          ? all.filter((d) =>
              deviceMatchesAllowedPrefixes(d.id, openvinoImageGenDevicePrefixes.value),
            )
          : all
      return {
        kind: 'media',
        devices,
        current: resolveSessionDevice(all, imageGeneration.sessionDeviceChoice(service)),
        pick: (device) =>
          imageGeneration.setSessionDevice(service, { id: device.id, uuid: device.uuid }),
      }
    }

    if (preset.sttPreset) {
      if (speechToText.selectedSttEngine === 'whisper') {
        const info = infoOf('openvino-backend')
        const devices = info?.sttDevices ?? []
        if (!info?.isSetUp || devices.length === 0) return undefined
        return {
          kind: 'speech',
          devices,
          current: resolveSessionDevice(
            devices,
            textInference.sessionDeviceChoice(OVMS_STT_DEVICE_KEY),
          ),
          pick: (device) =>
            textInference.setSessionDevice(OVMS_STT_DEVICE_KEY, {
              id: device.id,
              uuid: device.uuid,
            }),
        }
      }
      if (speechToText.selectedSttEngine === 'standalone') {
        if (!speechToText.isStandaloneAvailable) return undefined
        const service = 'whisper-backend'
        const devices = infoOf(service)?.devices ?? []
        return {
          kind: 'speech',
          devices,
          current: resolveSessionDevice(devices, textInference.sessionDeviceChoice(service)),
          pick: (device) =>
            textInference.setSessionDevice(service, { id: device.id, uuid: device.uuid }),
        }
      }
      return undefined
    }

    if (preset.ttsPreset) {
      if (textToSpeech.selectedEngine === 'external') return undefined
      const kokoro = textToSpeech.selectedEngine === 'kokoro'
      const info = infoOf(kokoro ? 'openvino-backend' : 'qwen3-tts-backend')
      if (!kokoro && !info?.isSetUp) return undefined
      const key = kokoro ? OVMS_TTS_DEVICE_KEY : 'qwen3-tts-backend'
      const devices = (kokoro ? info?.ttsDevices : info?.devices) ?? []
      return {
        kind: 'speech',
        devices,
        current: resolveSessionDevice(devices, textInference.sessionDeviceChoice(key)),
        pick: (device) => textInference.setSessionDevice(key, { id: device.id, uuid: device.uuid }),
      }
    }

    // A chat / agent LLM preset: the next send's device, a picked Agent's template
    // pin included — the same device a run inherits.
    const service = backendToService[agentTasks.nextSendInference.backend]
    if (!service) return undefined
    const devices = infoOf(service)?.devices ?? []
    return {
      kind: 'chat',
      devices,
      current: resolveSessionDevice(devices, agentTasks.nextSendInference.deviceChoice),
      pick: (device) =>
        textInference.setSessionDevice(service, { id: device.id, uuid: device.uuid }),
    }
  })

  return { target }
}
