<template>
  <Dialog v-model:open="open">
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{{ languages.DEMO_MODE_LEAVE_TITLE }}</DialogTitle>
        <DialogDescription>{{ languages.DEMO_MODE_LEAVE_DESCRIPTION }}</DialogDescription>
      </DialogHeader>
      <div class="flex flex-col gap-2 mt-2">
        <Input
          type="password"
          v-model="passcodeInput"
          :placeholder="languages.DEMO_MODE_SETUP_PASSCODE"
          :class="{ 'border-destructive': passcodeError }"
          @keydown.enter="confirmPasscode"
        />
        <div v-if="passcodeError" class="text-xs text-destructive">
          {{ languages.DEMO_MODE_LEAVE_WRONG_PASSCODE }}
        </div>
      </div>
      <DialogFooter>
        <Button variant="ghost" @click="open = false">{{ languages.COM_CANCEL }}</Button>
        <Button :disabled="verifying" @click="confirmPasscode">
          {{ languages.DEMO_MODE_SETTINGS_LEAVE }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useI18N } from '@/assets/js/store/i18n'

const { verify } = defineProps<{
  verify: (input: string) => Promise<boolean>
}>()

const emit = defineEmits<{
  confirmed: []
}>()

const languages = useI18N().state
const open = defineModel<boolean>('open', { required: true })
const passcodeInput = ref('')
const passcodeError = ref(false)
const verifying = ref(false)

watch(open, (isOpen) => {
  if (isOpen) {
    passcodeInput.value = ''
    passcodeError.value = false
  }
})

async function confirmPasscode() {
  if (verifying.value) return
  verifying.value = true
  const ok = await verify(passcodeInput.value).finally(() => (verifying.value = false))
  if (ok) {
    open.value = false
    emit('confirmed')
  } else {
    passcodeError.value = true
  }
}
</script>
