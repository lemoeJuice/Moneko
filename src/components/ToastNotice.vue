<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  visible: boolean
  message: string
  actionLabel?: string
}>()

const emit = defineEmits<{
  action: []
  dismiss: []
}>()

const startY = ref<number | null>(null)
const dragOffset = ref(0)
const isDragging = ref(false)

watch(() => props.visible, (visible) => {
  if (!visible) {
    startY.value = null
    dragOffset.value = 0
    isDragging.value = false
  }
})

const toastStyle = computed(() => {
  if (dragOffset.value <= 0) return undefined
  return {
    transform: `translateY(${dragOffset.value}px)`,
    opacity: Math.max(0.25, 1 - dragOffset.value / 72),
    transition: isDragging.value ? 'none' : undefined
  }
})

function onTouchStart(event: TouchEvent): void {
  const target = event.target as HTMLElement | null
  if (target?.closest('button')) return
  const touch = event.touches[0]
  if (!touch) return
  startY.value = touch.clientY
  dragOffset.value = 0
  isDragging.value = true
}

function onTouchMove(event: TouchEvent): void {
  if (startY.value === null) return
  const touch = event.touches[0]
  if (!touch) return
  const deltaY = touch.clientY - startY.value
  if (deltaY > 0) {
    dragOffset.value = deltaY
    if (deltaY > 6) event.preventDefault()
  } else {
    dragOffset.value = 0
  }
}

function onTouchEnd(): void {
  if (startY.value === null) return
  const shouldDismiss = dragOffset.value >= 24
  startY.value = null
  isDragging.value = false
  dragOffset.value = 0
  if (shouldDismiss) emit('dismiss')
}
</script>

<template>
  <Transition name="toast">
    <div
      v-if="visible"
      class="toast"
      :style="toastStyle"
      role="status"
      aria-live="polite"
      @touchstart.passive="onTouchStart"
      @touchmove="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="onTouchEnd"
    >
      <span>{{ message }}</span>
      <button v-if="actionLabel" type="button" @click="emit('action')">{{ actionLabel }}</button>
    </div>
  </Transition>
</template>
