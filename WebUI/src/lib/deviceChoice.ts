import type { DeviceChoice } from '@/types/chatIpc'

export type { DeviceChoice }

type DeviceEntry = { id: string; name?: string; uuid?: string | null; selected?: boolean }

/**
 * The whisper sub-server keeps its own device list on the OpenVINO service, so its
 * Session-owned choice lives in the bag's device map under this key.
 */
export const OVMS_STT_DEVICE_KEY = 'openvino-backend:stt'

/** The same for the kokoro speech sub-server, which must not follow the LLM onto the GPU. */
export const OVMS_TTS_DEVICE_KEY = 'openvino-backend:tts'

/**
 * A Session's device resolved against a live device list: the stored id first,
 * then the stable uuid when the id no longer matches (a driver re-enumeration),
 * and the machine-selected device when the Session never chose or its choice
 * is gone. Undefined when the list has nothing selected either.
 */
export function resolveSessionDevice<T extends DeviceEntry>(
  devices: readonly T[],
  choice: DeviceChoice | undefined,
): T | undefined {
  if (choice) {
    const byId = devices.find((d) => d.id === choice.id)
    if (byId) return byId
    const byUuid = choice.uuid ? devices.find((d) => d.uuid === choice.uuid) : undefined
    if (byUuid) return byUuid
  }
  return devices.find((d) => d.selected)
}

/** The choice a dropdown shows for a service: the Session's pick, else the machine's. */
export function displayDeviceId(
  devices: readonly DeviceEntry[],
  choice: DeviceChoice | undefined,
): string | undefined {
  return resolveSessionDevice(devices, choice)?.id
}

/**
 * Whether a stored choice still names a live device — ignoring the
 * machine-selection fallback `resolveSessionDevice` would apply.
 */
export function choiceResolves(
  devices: readonly DeviceEntry[],
  choice: DeviceChoice | undefined,
): boolean {
  if (!choice) return true
  const device = resolveSessionDevice(devices, choice)
  return !!device && (device.id === choice.id || device.uuid === choice.uuid)
}

/** A bag's `devices` record, keeping only entries shaped like a DeviceChoice. */
export function coerceDeviceMap(value: unknown): Record<string, DeviceChoice> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, DeviceChoice> = {}
  for (const [serviceName, choice] of Object.entries(value as Record<string, unknown>)) {
    if (choice && typeof choice === 'object' && typeof (choice as DeviceChoice).id === 'string') {
      out[serviceName] = {
        id: (choice as DeviceChoice).id,
        uuid: (choice as DeviceChoice).uuid ?? null,
      }
    }
  }
  return out
}
