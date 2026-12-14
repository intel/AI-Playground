<template>
  <drop-down-new
    :title="languages.SETTINGS_INFERENCE_DEVICE"
    @change="pickDevice"
    :value="value"
    :items="items"
  ></drop-down-new>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import DropDownNew from './DropDownNew.vue'
import { useBackendServices } from '@/assets/js/store/backendServices'

const props = defineProps<{
  backend: BackendServiceName
  allowedDevicePrefixes?: string[]
  // Show only the device name (e.g. "CPU") instead of "id: name" (e.g. "cpu: CPU").
  // Used by TTS, whose ids are torch device strings that add no user value.
  nameOnly?: boolean
  // The device the bound dropdown shows; picks are only emitted, never applied.
  modelValue?: string
  // Read the OpenVINO service's whisper (STT) device list instead of its LLM one.
  sttList?: boolean
  // Read the OpenVINO service's kokoro (TTS) device list instead of its LLM one.
  ttsList?: boolean
  // A leading non-device choice (e.g. "same as the session"): shown as an item and
  // reported through `unpin`, never as a device pick.
  unpinnedItem?: { id: string; label: string }
}>()
const emit = defineEmits<{
  'update:modelValue': [deviceId: string, device: InferenceDevice | undefined]
  unpin: []
}>()

const pickDevice = (item: string) => {
  if (props.unpinnedItem && item === props.unpinnedItem.id) {
    emit('unpin')
    return
  }
  emit(
    'update:modelValue',
    item,
    devices.value.find((d) => d.id === item),
  )
}
const backendServices = useBackendServices()
const serviceInfo = computed(() =>
  backendServices?.info?.find((bs) => bs.serviceName === props.backend),
)
const devices = computed(() =>
  props.sttList
    ? (serviceInfo.value?.sttDevices ?? [])
    : props.ttsList
      ? (serviceInfo.value?.ttsDevices ?? [])
      : (serviceInfo.value?.devices ?? []),
)
const visibleDevices = computed(() => {
  const prefixes = props.allowedDevicePrefixes
  if (!prefixes || prefixes.length === 0) return devices.value
  const upper = prefixes.map((p) => p.trim().toUpperCase()).filter(Boolean)
  if (upper.length === 0) return devices.value
  return devices.value.filter((d) => upper.some((p) => d.id.toUpperCase().startsWith(p)))
})
// `selectedDevice` reads from the unfiltered device list so the dropdown's
// value reflects the bound pick even if that device has been
// filtered out -- avoids silently lying about which device is in use. Items
// shown to the user are still restricted to `visibleDevices`.
const selectedDevice = computed(
  () => devices.value.find((d) => d.id === props.modelValue) ?? visibleDevices.value[0],
)
const value = computed(() =>
  props.unpinnedItem && props.modelValue === props.unpinnedItem.id
    ? props.unpinnedItem.id
    : (selectedDevice.value?.id ?? ''),
)
const items = computed(() => [
  ...(props.unpinnedItem
    ? [{ label: props.unpinnedItem.label, value: props.unpinnedItem.id, active: true }]
    : []),
  ...visibleDevices.value.map(deviceToItem),
])
const deviceToItem = (d: InferenceDevice) => ({
  label: props.nameOnly ? d.name : `${d.id}: ${d.name}`,
  value: d.id,
  active: true,
})
</script>
