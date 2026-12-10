<template>
  <Dialog v-model:open="open">
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{{ languages.DEMO_MODE_ENTER_TITLE }}</DialogTitle>
        <DialogDescription>{{ languages.DEMO_MODE_ENTER_DESCRIPTION }}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" @click="open = false">{{ languages.COM_CANCEL }}</Button>
        <Button @click="confirm">{{ languages.DEMO_MODE_ENTER_CONFIRM }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useI18N } from '@/assets/js/store/i18n'

const emit = defineEmits<{
  confirmed: []
}>()

const languages = useI18N().state
const open = defineModel<boolean>('open', { required: true })

function confirm() {
  open.value = false
  emit('confirmed')
}
</script>
