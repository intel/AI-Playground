<template>
  <div class="px-12 py-5 max-w-5xl w-5xl">
    <h1 class="text-center py-1 px-4 rounded-sm text-3xl font-bold">
      {{ t('DEMO_MODE_SETUP_TITLE') }}
    </h1>
    <p class="text-center text-xs text-muted-foreground pt-2">
      {{ t('DEMO_MODE_SETUP_INTRO') }}
    </p>

    <form class="flex flex-col gap-6 pt-6 max-w-xl mx-auto" @submit.prevent="done">
      <div class="flex flex-col gap-1">
        <p class="text-xs text-muted-foreground">
          {{
            demoMode.sharedInstall
              ? t('DEMO_MODE_SETUP_STORED_MACHINE')
              : t('DEMO_MODE_SETUP_STORED_USER')
          }}
        </p>
        <p v-if="demoMode.policyPresent" class="text-xs font-medium">
          {{ t('DEMO_MODE_SET_BY_ADMIN') }}
        </p>
      </div>

      <fieldset class="flex flex-col gap-2">
        <legend class="text-sm font-semibold pb-2">{{ t('DEMO_MODE_SETUP_TEMPLATE') }}</legend>
        <RadioGroup
          :model-value="options.demoModeTemplate"
          class="grid grid-cols-3 gap-2"
          @update:model-value="(value) => selectTemplate(value as SharedUseTemplate)"
        >
          <Label
            v-for="template in TEMPLATES"
            :key="template.id"
            :for="`demo-template-${template.id}`"
            class="flex flex-col items-start gap-1.5 rounded-lg border p-3 cursor-pointer has-[button[data-state=checked]]:border-primary"
          >
            <span class="flex items-center gap-2">
              <RadioGroupItem :id="`demo-template-${template.id}`" :value="template.id" />
              <span class="font-medium">{{ t(template.label) }}</span>
            </span>
            <span class="text-xs font-normal text-muted-foreground">{{ t(template.hint) }}</span>
          </Label>
        </RadioGroup>
      </fieldset>

      <fieldset class="flex flex-col gap-4">
        <legend class="text-sm font-semibold pb-2">{{ t('DEMO_MODE_SECTION_ACCESS') }}</legend>
        <div class="flex flex-col gap-1.5">
          <Label for="demo-passcode">{{ t('DEMO_MODE_SETUP_PASSCODE') }}</Label>
          <Input
            id="demo-passcode"
            v-model="passcode"
            type="password"
            autocomplete="new-password"
            :placeholder="wizard.demoModeHasPasscode ? t('DEMO_MODE_SETUP_PASSCODE_KEEP') : ''"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <Label for="demo-passcode-confirm">{{ t('DEMO_MODE_SETUP_PASSCODE_CONFIRM') }}</Label>
          <Input
            id="demo-passcode-confirm"
            v-model="passcodeConfirm"
            type="password"
            autocomplete="new-password"
            :aria-invalid="passcodeMismatch || undefined"
          />
          <span v-if="passcodeMismatch" role="alert" class="text-xs text-destructive">
            {{ t('DEMO_MODE_SETUP_PASSCODE_MISMATCH') }}
          </span>
          <span v-else-if="passcodeMissing" role="alert" class="text-xs text-destructive">
            {{
              demoMode.policyPasscodeUnhashed
                ? t('DEMO_MODE_SETUP_PASSCODE_UNHASHED')
                : t('DEMO_MODE_SETUP_PASSCODE_REQUIRED')
            }}
          </span>
        </div>
        <SharedUseOptionToggle
          id="demo-kiosk"
          :label="t('DEMO_MODE_OPTION_KIOSK')"
          :hint="t('DEMO_MODE_OPTION_KIOSK_HINT')"
          :model-value="options.demoModeKiosk"
          @update:model-value="(value) => setOption('demoModeKiosk', value)"
        />
        <SharedUseOptionToggle
          id="demo-lock-settings"
          :label="t('DEMO_MODE_OPTION_LOCK_SETTINGS')"
          :hint="t('DEMO_MODE_OPTION_LOCK_SETTINGS_HINT')"
          :model-value="options.demoModeLockSettings"
          @update:model-value="(value) => setOption('demoModeLockSettings', value)"
        />
        <SharedUseOptionToggle
          id="demo-disable-prompt"
          :label="t('DEMO_MODE_SETUP_DISABLE_PROMPT')"
          :hint="t('DEMO_MODE_SETUP_DISABLE_PROMPT_HINT')"
          :model-value="options.demoModePromptDisabled"
          @update:model-value="(value) => setOption('demoModePromptDisabled', value)"
        />
        <SharedUseOptionToggle
          id="demo-attachments"
          :label="t('DEMO_MODE_OPTION_ATTACHMENTS')"
          :hint="t('DEMO_MODE_OPTION_ATTACHMENTS_HINT')"
          :model-value="options.demoModeAllowAttachments && !options.demoModePromptDisabled"
          :disabled="options.demoModePromptDisabled"
          @update:model-value="(value) => setOption('demoModeAllowAttachments', value)"
        />
      </fieldset>

      <fieldset class="flex flex-col gap-4">
        <legend class="text-sm font-semibold pb-2">{{ t('DEMO_MODE_SECTION_SAFETY') }}</legend>
        <SharedUseOptionToggle
          id="demo-safety-locked"
          :label="t('DEMO_MODE_OPTION_SAFETY_LOCKED')"
          :hint="t('DEMO_MODE_OPTION_SAFETY_LOCKED_HINT')"
          :model-value="options.demoModeSafetyLocked"
          @update:model-value="(value) => setOption('demoModeSafetyLocked', value)"
        />
        <div v-if="options.demoModeSafetyLocked" class="flex flex-col gap-1.5 pl-6">
          <Label for="demo-safety-strength">{{ t('DEMO_MODE_OPTION_SAFETY_STRENGTH') }}</Label>
          <Input
            id="demo-safety-strength"
            v-model="strength"
            class="w-32"
            type="number"
            min="0"
            max="1"
            step="0.01"
            inputmode="decimal"
            :aria-invalid="strengthInvalid || undefined"
          />
          <span v-if="strengthInvalid" role="alert" class="text-xs text-destructive">
            {{ t('DEMO_MODE_OPTION_SAFETY_STRENGTH_INVALID') }}
          </span>
          <span v-else-if="strengthLow" role="status" class="text-xs text-amber-500">
            {{ t('DEMO_MODE_OPTION_SAFETY_STRENGTH_LOW') }}
          </span>
        </div>
        <SharedUseOptionToggle
          id="demo-preview-disabled"
          :label="t('DEMO_MODE_OPTION_PREVIEW_DISABLED')"
          :hint="t('DEMO_MODE_OPTION_PREVIEW_DISABLED_HINT')"
          :model-value="options.demoModePreviewDisabled"
          @update:model-value="(value) => setOption('demoModePreviewDisabled', value)"
        />
        <SharedUseOptionToggle
          id="demo-tools-disabled"
          :label="t('DEMO_MODE_OPTION_TOOLS_DISABLED')"
          :hint="t('DEMO_MODE_OPTION_TOOLS_DISABLED_HINT')"
          :model-value="options.demoModeToolCallingDisabled"
          @update:model-value="(value) => setOption('demoModeToolCallingDisabled', value)"
        />

        <div class="flex flex-col gap-2">
          <span id="demo-presets-label" class="text-sm font-medium">
            {{ t('DEMO_MODE_PRESETS') }}
          </span>
          <span class="text-xs text-muted-foreground">{{ t('DEMO_MODE_PRESETS_HINT') }}</span>
          <div
            role="group"
            aria-labelledby="demo-presets-label"
            class="flex flex-col gap-3 rounded-lg border p-3 max-h-80 overflow-y-auto"
          >
            <div v-for="group in presetGroups" :key="group.key" class="flex flex-col gap-2">
              <span class="text-xs font-semibold uppercase text-muted-foreground">
                {{ group.label }}
              </span>
              <SharedUseOptionToggle
                v-for="preset in group.presets"
                :id="`demo-preset-${group.key}-${preset.name}`"
                :key="preset.name"
                :label="preset.name"
                :hint="forcedOff(preset) ? t('DEMO_MODE_PRESETS_NO_SAFETY') : undefined"
                :model-value="!forcedOff(preset) && presetEnabled(preset.name)"
                :disabled="forcedOff(preset)"
                @update:model-value="(value) => setPresetEnabled(preset.name, value)"
              />
            </div>
          </div>
        </div>
      </fieldset>

      <fieldset class="flex flex-col gap-4">
        <legend class="text-sm font-semibold pb-2">{{ t('DEMO_MODE_SECTION_GUIDANCE') }}</legend>
        <SharedUseOptionToggle
          id="demo-guidance"
          :label="t('DEMO_MODE_OPTION_GUIDANCE')"
          :hint="t('DEMO_MODE_OPTION_GUIDANCE_HINT')"
          :model-value="options.demoModeGuidance"
          @update:model-value="(value) => setOption('demoModeGuidance', value)"
        />
        <SharedUseOptionToggle
          id="demo-sample-prompts"
          :label="t('DEMO_MODE_OPTION_SAMPLE_PROMPTS')"
          :hint="t('DEMO_MODE_OPTION_SAMPLE_PROMPTS_HINT')"
          :model-value="options.demoModeSamplePrompts"
          :disabled="options.demoModePromptDisabled"
          @update:model-value="(value) => setOption('demoModeSamplePrompts', value)"
        />
      </fieldset>

      <fieldset class="flex flex-col gap-4">
        <legend class="text-sm font-semibold pb-2">{{ t('DEMO_MODE_SECTION_SESSION') }}</legend>
        <div class="flex flex-col gap-1.5">
          <Label for="demo-reset-timeout">{{ t('DEMO_MODE_SETUP_RESET_TIMEOUT') }}</Label>
          <Input
            id="demo-reset-timeout"
            v-model="resetTimeout"
            type="number"
            min="1"
            step="1"
            inputmode="numeric"
            :aria-invalid="resetTimeoutInvalid || undefined"
          />
          <span v-if="resetTimeoutInvalid" role="alert" class="text-xs text-destructive">
            {{ t('DEMO_MODE_SETUP_RESET_TIMEOUT_INVALID') }}
          </span>
          <span v-else class="text-xs text-muted-foreground">
            {{ t('DEMO_MODE_SETUP_RESET_TIMEOUT_HINT') }}
          </span>
        </div>
        <SharedUseOptionToggle
          id="demo-ephemeral"
          :label="t('DEMO_MODE_OPTION_EPHEMERAL')"
          :hint="t('DEMO_MODE_OPTION_EPHEMERAL_HINT')"
          :model-value="options.demoModeEphemeral"
          @update:model-value="(value) => setOption('demoModeEphemeral', value)"
        />
      </fieldset>
    </form>

    <SetupWizardFooter
      :primary-label="t('DEMO_MODE_SETUP_DONE')"
      :primary-disabled="!canSave || hashing"
      @back="wizard.cancelDemoModeSetup()"
      @primary="done"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useSetupWizard } from '@/assets/js/store/setupWizard'
import { useDemoMode } from '@/assets/js/store/demoMode'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import SetupWizardFooter from '@/components/SetupWizardFooter.vue'
import SharedUseOptionToggle from '@/components/SharedUseOptionToggle.vue'
import { hashDemoPasscode } from '@/lib/demoPasscode'
import {
  isPresetDisabledByList,
  normalizeSharedUseOptions,
  resolvedDisabledPresets,
  templateOptions,
  type SharedUseOptions,
  type SharedUsePresetEntry,
  type SharedUseTemplate,
} from '@/lib/sharedUsePolicy'
import { createAppError } from '@/assets/js/errors/appError'

const TEMPLATES: { id: SharedUseTemplate; label: string; hint: string }[] = [
  {
    id: 'tradeShow',
    label: 'DEMO_MODE_TEMPLATE_TRADE_SHOW',
    hint: 'DEMO_MODE_TEMPLATE_TRADE_SHOW_HINT',
  },
  {
    id: 'classroom',
    label: 'DEMO_MODE_TEMPLATE_CLASSROOM',
    hint: 'DEMO_MODE_TEMPLATE_CLASSROOM_HINT',
  },
  { id: 'custom', label: 'DEMO_MODE_TEMPLATE_CUSTOM', hint: 'DEMO_MODE_TEMPLATE_CUSTOM_HINT' },
]

const CATEGORY_LABELS: Record<string, string> = {
  chat: 'MODE_CHAT',
  audio: 'MODE_AUDIO',
  'create-images': 'MODE_IMAGE_GEN',
  'edit-images': 'MODE_IMAGE_EDIT',
  'create-videos': 'MODE_VIDEO',
}

const wizard = useSetupWizard()
const demoMode = useDemoMode()
const errors = useErrors()
const i18n = useI18N()

function t(key: string) {
  return i18n.state[key] ?? key
}

const passcode = ref('')
const passcodeConfirm = ref('')
const resetTimeout = ref<string | number>(wizard.demoModeView.resetInSeconds ?? '')
const options = ref<SharedUseOptions>({ ...wizard.demoModeView.options })
const strength = ref<string | number>(options.value.demoModeSafetyStrength)
const presets = ref<SharedUsePresetEntry[]>([])
const hashing = ref(false)

onMounted(async () => {
  try {
    presets.value = await window.electronAPI.demoMode.listPresets()
  } catch (error) {
    errors.report(
      createAppError({
        category: 'setup',
        code: 'demo-mode/list-presets-failed',
        userMessage: t('DEMO_MODE_PRESETS_LOAD_FAILED'),
        technicalMessage: String(error),
        surface: 'toast',
        cause: error,
      }),
    )
  }
})

const presetNames = computed(() => presets.value.map((preset) => preset.name))

/** Leaving a template keeps what it disabled, so Custom starts from the same list. */
function asCustom(current: SharedUseOptions): SharedUseOptions {
  if (current.demoModeTemplate === 'custom') return current
  const disabled = current.demoModeDisabledPresets ?? []
  return {
    ...current,
    demoModeTemplate: 'custom',
    demoModeDisabledPresets: [
      ...new Set([...disabled, ...resolvedDisabledPresets(current, presetNames.value)]),
    ],
  }
}

function selectTemplate(template: SharedUseTemplate) {
  options.value =
    template === 'custom' ? asCustom(options.value) : templateOptions(template, options.value)
  strength.value = options.value.demoModeSafetyStrength
}

function setOption<K extends keyof SharedUseOptions>(key: K, value: SharedUseOptions[K]) {
  options.value = normalizeSharedUseOptions({ ...asCustom(options.value), [key]: value })
}

const parsedStrength = computed(() => {
  const text = String(strength.value).trim()
  const value = Number(text)
  return text !== '' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined
})
const strengthInvalid = computed(
  () => options.value.demoModeSafetyLocked && parsedStrength.value === undefined,
)
const strengthLow = computed(() => (parsedStrength.value ?? 1) < 0.5)

watch(parsedStrength, (value) => {
  if (value === undefined || value === options.value.demoModeSafetyStrength) return
  setOption('demoModeSafetyStrength', value)
})

function forcedOff(preset: SharedUsePresetEntry): boolean {
  return options.value.demoModeSafetyLocked && !preset.hasSafetyNode
}

function presetEnabled(name: string): boolean {
  return !isPresetDisabledByList(options.value, name)
}

function setPresetEnabled(name: string, enabled: boolean) {
  const disabled = new Set(asCustom(options.value).demoModeDisabledPresets ?? [])
  if (enabled) disabled.delete(name)
  else disabled.add(name)
  setOption('demoModeDisabledPresets', [...disabled])
}

const presetGroups = computed(() => {
  const groups = new Map<string, SharedUsePresetEntry[]>()
  for (const preset of presets.value) {
    const key = preset.kind === 'chat' && preset.category !== 'audio' ? 'chat' : preset.category
    groups.set(key, [...(groups.get(key) ?? []), preset])
  }
  return [...groups.entries()].map(([key, entries]) => ({
    key,
    label: CATEGORY_LABELS[key] ? t(CATEGORY_LABELS[key]) : key,
    presets: entries.sort((a, b) => a.name.localeCompare(b.name)),
  }))
})

const willBeEnabled = computed(() => wizard.demoModeView.enabled || wizard.demoModeSetupEnabling)
const passcodeMismatch = computed(
  () => passcodeConfirm.value !== '' && passcode.value !== passcodeConfirm.value,
)
const passcodeMissing = computed(
  () => willBeEnabled.value && !wizard.demoModeHasPasscode && passcode.value === '',
)
const parsedResetTimeout = computed(() => {
  const text = String(resetTimeout.value).trim()
  if (text === '') return null
  const value = Number(text)
  return Number.isInteger(value) && value >= 1 ? value : undefined
})
const resetTimeoutInvalid = computed(() => parsedResetTimeout.value === undefined)

const canSave = computed(
  () =>
    !passcodeMissing.value &&
    !resetTimeoutInvalid.value &&
    !strengthInvalid.value &&
    passcode.value === passcodeConfirm.value,
)

async function done() {
  const resetInSeconds = parsedResetTimeout.value
  if (!canSave.value || hashing.value || resetInSeconds === undefined) return
  hashing.value = true
  try {
    const passcodeHash = passcode.value ? await hashDemoPasscode(passcode.value) : undefined
    wizard.applyDemoModeSetup({
      passcodeHash,
      resetInSeconds,
      options: options.value,
    })
  } finally {
    hashing.value = false
  }
}
</script>
