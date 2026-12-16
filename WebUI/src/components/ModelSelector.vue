<script lang="ts" setup>
import { nextTick, ref } from 'vue'
import { type LlmBackend, type LlmModel, useTextInference } from '@/assets/js/store/textInference'
import { usePresets } from '@/assets/js/store/presets'
import { useBackendServices } from '@/assets/js/store/backendServices'
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ChevronDownIcon, MagnifyingGlassIcon, StarIcon } from '@heroicons/vue/24/solid'
import ModelCapabilities from './ModelCapabilities.vue'
import ModelVramFit from './ModelVramFit.vue'
import VramChipIcon from './VramChipIcon.vue'
import CapabilityIcons, { type ExtraFilter } from './CapabilityIcons.vue'
import type { CapabilityKey } from '@/assets/js/capabilities'
import { filterModelChoices, llmModelChoices, type ModelChoicePreset } from '@/lib/llmModelChoices'
import { llamaCppFitTarget, vramFitTarget, useVramFitLevels } from '@/lib/useLlamaCppVramFit'
import { useI18N } from '@/assets/js/store/i18n'
import { modelName } from '@/lib/modelNames'
import { groupModelFamilies } from '@/lib/modelFamilies'
import type { VramFitVerdict } from '@/lib/vram'

// Each prop left out falls back to the chat store; `bound` ties the pick to `modelValue`
// (emitted, never selected in the store). `autoSelect` replaces a pick the list no longer offers.
const props = defineProps<{
  bound?: boolean
  backend?: LlmBackend
  preset?: ModelChoicePreset | null
  onNpu?: boolean
  modelValue?: string
  autoSelect?: boolean
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  contentClass?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [modelName: string] }>()

const textInference = useTextInference()
const presetsStore = usePresets()
const backendServices = useBackendServices()

const backend = computed(() => props.backend ?? textInference.backend)

const currentModel = computed(() =>
  props.bound
    ? textInference.llmModels.find((m) => m.type === backend.value && m.name === props.modelValue)
    : textInference.llmModels.find((m) => m.active && m.type === backend.value),
)

const value = computed(() => (props.bound ? props.modelValue : currentModel.value?.name) ?? '')

// The trigger's fit chip judges the selected model; unbound it follows the store's active one.
// A Hybrid Cloud model is a target too — its chip says 0 GB rather than nothing.
const boundFitTarget = computed(() => vramFitTarget(currentModel.value))

function select(modelName: string) {
  if (props.bound) emit('update:modelValue', modelName)
  else textInference.selectModel(backend.value, modelName)
}

// User-driven picker controls: a case-insensitive substring search and a set of
// capability filters toggled from the icon row. These narrow the list on top of
// any preset-level requirements (Phison large-MoE, …).
const open = ref(false)
const search = ref('')
const activeFilters = ref<Set<CapabilityKey>>(new Set())
const fitsOnly = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)

const i18nState = useI18N().state
const { levelOf } = useVramFitLevels()

// Only llama.cpp models get a verdict, so on any other backend the toggle would
// be a control that cannot change the list.
const fitFilterAvailable = computed(() => backend.value === 'llamaCPP')

const fitFilters = computed<ExtraFilter[]>(() =>
  fitFilterAvailable.value
    ? [
        {
          key: 'fits',
          label: i18nState.VRAM_FIT_FILTER,
          icon: VramChipIcon,
          active: fitsOnly.value,
          hint: fitsOnly.value ? i18nState.VRAM_FIT_FILTER_ON : i18nState.VRAM_FIT_FILTER_OFF,
        },
      ]
    : [],
)

function toggleFilter(key: CapabilityKey) {
  const next = new Set(activeFilters.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  activeFilters.value = next
}

// reka-ui focuses the first menu item when the content opens; prevent that and
// focus the search field instead so the user can type immediately.
function onOpenAutoFocus(e: Event) {
  e.preventDefault()
  nextTick(() => searchInput.value?.focus())
}

const entries = computed(() => {
  const choices = llmModelChoices(textInference.llmModels, {
    backend: backend.value,
    preset: props.preset !== undefined ? props.preset : presetsStore.activePresetWithVariant,
    onNpu: props.onNpu ?? textInference.runningOnOpenvinoNpu,
    phisonSsdDetected: backendServices.phisonSsdDetected,
  })

  const filtered = filterModelChoices(choices, {
    search: search.value,
    capabilities: activeFilters.value,
  })
  // Size filter: green and yellow stay; red goes, and so does a model whose
  // header came back empty — an unknown size is not a model to offer. A
  // header still in flight has no verdict at all and is left alone, or the
  // list would empty itself while it loads. (Cloud rows never reach here:
  // the filter is only offered on the llama.cpp backend.)
  if (!fitsOnly.value) return filtered
  return filtered.filter((m) => {
    const level = levelOf(llamaCppFitTarget(m))
    if (level === 'over' || level === 'unknown') return false
    return true
  })
})

const families = computed(() => groupModelFamilies(entries.value, value.value))

const FIT_BORDER: Record<VramFitVerdict, string> = {
  easy: 'border-[#439921]',
  tight: 'border-[#e1ad30]',
  over: 'border-destructive',
  unknown: 'border-border',
}

// llama.cpp quants are sized off their header; other backends have no verdict to colour by.
function quantBorder(entry: LlmModel): string {
  const level = levelOf(llamaCppFitTarget(entry))
  return level ? FIT_BORDER[level] : 'border-border'
}

function pick(name: string) {
  select(name)
  open.value = false
}

const selectedItem = computed(() => {
  const model = entries.value.find((m) => m.name === value.value)
  return model
    ? { label: modelName(model.name, model).label, value: model.name, active: model.downloaded }
    : { label: 'Select...', value: '', active: false }
})

// Auto-select first model when current selection is not in the filtered list
watchEffect(() => {
  if (!props.autoSelect) return
  const currentValue = value.value
  const available = entries.value

  // A sent Agent session keeps its stored model; an unusable one blocks Send instead.
  if (!props.bound && textInference.sessionSettingsPinned) return
  // If current selection is not in the filtered list, select the first available
  if (available.length > 0 && !available.some((m) => m.name === currentValue)) {
    select(available[0].name)
  }
})
</script>

<template>
  <DropdownMenu v-model:open="open">
    <DropdownMenuTrigger as-child>
      <slot name="trigger" :label="selectedItem.label">
        <button class="group w-full">
          <div
            class="w-full h-[30px] rounded-md bg-card border border-border text-foreground px-3 flex items-center gap-2 overflow-hidden group-disabled:opacity-50 group-disabled:cursor-not-allowed"
          >
            <div
              class="w-2 h-2 rounded-full shrink-0"
              :class="selectedItem.active ? 'bg-primary' : 'bg-muted-foreground'"
            ></div>
            <span class="text-xs flex-1 min-w-0 text-left truncate">
              {{ selectedItem.label }}
            </span>
            <div class="flex items-center gap-1 shrink-0">
              <ModelVramFit
                v-if="props.bound && boundFitTarget"
                :key="boundFitTarget.name"
                :model="boundFitTarget"
                as="span"
              />
              <ModelVramFit v-else-if="!props.bound" />
              <ModelCapabilities v-if="currentModel" :model="currentModel" />
              <ChevronDownIcon class="size-4 text-muted-foreground"></ChevronDownIcon>
            </div>
          </div>
        </button>
      </slot>
    </DropdownMenuTrigger>
    <!-- Anchored to the trigger's end (its right edge sits at the settings panel's
         right padding) so the wider menu grows left into the panel instead of
         overflowing off-screen. max-w keeps it inside the viewport on narrow windows. -->
    <DropdownMenuContent
      :side="side"
      :align="align ?? 'end'"
      :class="[
        'w-[28rem] max-w-[calc(100vw-2rem)] rounded-md p-[3px] border border-border bg-card',
        contentClass ?? 'z-[100]',
      ]"
      @open-auto-focus="onOpenAutoFocus"
    >
      <!-- Search + capability filters on one row. Kept outside the scrolling list
           so they stay visible, and shielded from the menu's typeahead/arrow-key
           navigation via keydown/pointerdown .stop. The search field flexes to fill
           the row, so when a capability (e.g. NPU) is hidden the layout rescales. -->
      <div class="px-2 py-2 flex items-center gap-2" @pointerdown.stop>
        <div
          class="flex flex-1 min-w-0 items-center gap-2 rounded-md border border-border bg-background px-2"
        >
          <MagnifyingGlassIcon class="size-3.5 text-muted-foreground shrink-0" />
          <input
            ref="searchInput"
            v-model="search"
            type="text"
            placeholder="Search models…"
            class="w-full bg-transparent py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
            @keydown.stop
          />
        </div>
        <div class="shrink-0">
          <CapabilityIcons
            mode="filter"
            :active-keys="activeFilters"
            :extras="fitFilters"
            icon-size="size-4"
            @toggle="toggleFilter"
            @toggle-extra="fitsOnly = !fitsOnly"
          />
        </div>
      </div>
      <DropdownMenuSeparator class="bg-border" />
      <div class="py-1 max-h-[280px] overflow-y-auto">
        <div v-if="families.length === 0" class="px-4 py-2 text-xs text-muted-foreground">
          No models match your search and filters.
        </div>
        <!-- One row per model; its quants are chips. The row picks the default quant. -->
        <DropdownMenuItem
          v-for="family in families"
          :key="family.key"
          @click="() => select(family.defaultEntry.name)"
          class="text-sm px-4 py-1 flex flex-col items-stretch gap-1 text-left hover:bg-muted text-foreground group"
        >
          <div class="flex items-center min-w-0 gap-2">
            <StarIcon
              v-if="family.quants.some((q) => q.entry.favorite)"
              class="size-3 shrink-0 text-primary"
            />
            <span class="flex-1 min-w-0 truncate">{{ family.family }}</span>
            <div class="flex items-center gap-1 shrink-0">
              <ModelVramFit :model="vramFitTarget(family.defaultEntry)" as="span" />
              <CapabilityIcons :model="family.defaultEntry" icon-size="size-3.5" />
            </div>
          </div>
          <!-- A name with no quant (cloud model ids) is the row itself: no chip repeats it. -->
          <div v-if="family.quants.some((q) => q.chip)" class="flex flex-wrap gap-1 min-w-0">
            <button
              v-for="q in family.quants.filter((quant) => quant.chip)"
              :key="q.entry.name"
              type="button"
              :aria-label="`${family.family} · ${q.chip}`"
              :aria-pressed="q.entry.name === value"
              class="flex max-w-full items-center gap-1 rounded border px-1.5 py-px text-[10px] leading-4"
              :class="[
                quantBorder(q.entry),
                q.entry.name === value
                  ? 'bg-primary/20 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              ]"
              @click.stop="pick(q.entry.name)"
            >
              <span
                class="size-1.5 shrink-0 rounded-full"
                :class="q.entry.downloaded ? 'bg-primary' : 'bg-muted-foreground/40'"
              ></span>
              <span class="truncate">{{ q.chip }}</span>
            </button>
          </div>
        </DropdownMenuItem>
      </div>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
