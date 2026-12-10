<template>
  <div class="flex items-start gap-2">
    <Checkbox
      :id="id"
      class="mt-0.5"
      :model-value="modelValue"
      :disabled="disabled"
      @update:model-value="(value) => emit('update:modelValue', value === true)"
    />
    <div class="flex flex-col gap-1">
      <Label :for="id" :class="disabled ? 'opacity-60' : ''">{{ label }}</Label>
      <span v-if="hint" class="text-xs text-muted-foreground">{{ hint }}</span>
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'

defineProps<{
  id: string
  label: string
  hint?: string
  modelValue: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()
</script>
