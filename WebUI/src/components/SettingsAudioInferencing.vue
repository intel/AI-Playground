<template>
  <SettingsTabLayout>
    <template #picker>
      <PresetSelector
        type="chat"
        :categories="[AUDIO_CATEGORY]"
        :model-value="presetsStore.activePresetName || undefined"
        @update:model-value="changePreset"
      />
    </template>

    <!-- A Session-owned pick: it applies at the Session's next use, not machine-wide. -->
    <SettingsRow
      v-if="sessionDeviceBackend"
      role="group"
      :aria-label="languages.DEVICE"
      :label="languages.DEVICE"
    >
      <DeviceSelector
        :backend="sessionDeviceBackend"
        :stt-list="sessionDeviceStt"
        :tts-list="sessionDeviceTts"
        name-only
        :model-value="
          sessionDeviceStt
            ? textInference.sessionSttDeviceDisplayId()
            : sessionDeviceTts
              ? textInference.sessionTtsDeviceDisplayId()
              : textInference.sessionDeviceDisplayId(sessionDeviceKey)
        "
        @update:model-value="pickSessionDevice"
      />
    </SettingsRow>

    <!-- The speech engines are global (ADR-0004), so their settings apply to all sessions. -->
    <template v-if="isTtsPreset || isSttPreset" #machine>
      <SettingsTtsInferencing v-if="isTtsPreset" />
      <SettingsStt v-else />
      <PresetResetButton
        :reset="resetSpeechSettings"
        :label="languages.AUDIO_RESET_SPEECH_DEFAULTS"
      />
    </template>
  </SettingsTabLayout>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18N } from '@/assets/js/store/i18n'
import { AUDIO_CATEGORY, usePresets } from '@/assets/js/store/presets'
import { useTextInference } from '@/assets/js/store/textInference'
import { useTextToSpeech } from '@/assets/js/store/textToSpeech'
import { useSpeechToText } from '@/assets/js/store/speechToText'
import { useBackendServices } from '@/assets/js/store/backendServices'
import { OVMS_STT_DEVICE_KEY, OVMS_TTS_DEVICE_KEY } from '@/lib/deviceChoice'
import DeviceSelector from '@/components/DeviceSelector.vue'
import PresetResetButton from '@/components/PresetResetButton.vue'
import PresetSelector from '@/components/PresetSelector.vue'
import SettingsRow from '@/components/SettingsRow.vue'
import SettingsStt from '@/components/SettingsStt.vue'
import SettingsTabLayout from '@/components/SettingsTabLayout.vue'
import SettingsTtsInferencing from '@/components/SettingsTtsInferencing.vue'
import { useActiveAudioPreset, useSpeechSettingsReset } from '@/assets/js/activeAudioPreset'
import { usePresetPicker } from '@/assets/js/presetPicker'

const languages = useI18N().state
const presetsStore = usePresets()
const textInference = useTextInference()
const textToSpeech = useTextToSpeech()
const speechToText = useSpeechToText()
const backendServices = useBackendServices()
const { isTtsPreset, isSttPreset } = useActiveAudioPreset()
const { resetSpeechSettings } = useSpeechSettingsReset()
const { changePreset } = usePresetPicker({ skipModeSwitch: true })

/** The service whose device the Session picks for the active speech engine. */
const sessionDeviceBackend = computed(() => {
  if (isTtsPreset.value) {
    if (textToSpeech.selectedEngine === 'qwen3') {
      return qwen3BackendSetUp.value ? ('qwen3-tts-backend' as const) : undefined
    }
    if (textToSpeech.selectedEngine === 'kokoro') return 'openvino-backend' as const
    return undefined
  }
  if (isSttPreset.value) {
    if (speechToText.selectedSttEngine === 'whisper') {
      return openVinoSetUp.value && sttDevices.value.length > 0
        ? ('openvino-backend' as const)
        : undefined
    }
    if (speechToText.selectedSttEngine === 'standalone') {
      return speechToText.isStandaloneAvailable ? ('whisper-backend' as const) : undefined
    }
  }
  return undefined
})

/** The OVMS whisper sub-server keeps its own device list, under its own bag key. */
const sessionDeviceStt = computed(
  () =>
    isSttPreset.value &&
    speechToText.selectedSttEngine === 'whisper' &&
    sessionDeviceBackend.value === 'openvino-backend',
)

/** The kokoro sub-server likewise. */
const sessionDeviceTts = computed(
  () => isTtsPreset.value && sessionDeviceBackend.value === 'openvino-backend',
)

const sessionDeviceKey = computed(() =>
  sessionDeviceStt.value
    ? OVMS_STT_DEVICE_KEY
    : sessionDeviceTts.value
      ? OVMS_TTS_DEVICE_KEY
      : (sessionDeviceBackend.value ?? ''),
)

const qwen3BackendSetUp = computed(
  () => backendServices.info.find((s) => s.serviceName === 'qwen3-tts-backend')?.isSetUp === true,
)

const openVinoSetUp = computed(
  () => backendServices.info.find((s) => s.serviceName === 'openvino-backend')?.isSetUp === true,
)

const sttDevices = computed(
  () => backendServices.info.find((s) => s.serviceName === 'openvino-backend')?.sttDevices ?? [],
)

function pickSessionDevice(_id: string, device: InferenceDevice | undefined): void {
  if (!device || !sessionDeviceKey.value) return
  textInference.setSessionDevice(sessionDeviceKey.value, {
    id: device.id,
    uuid: device.uuid,
  })
}
</script>
