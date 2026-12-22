<script setup lang="ts">
// Server notifications (pause, resume, gates waiting) shown in the page; also sent to the browser when enabled.
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useServerEvents } from './useServerEvents'
import { showNotification } from './notify'

interface Toast { id: number; title: string; body: string; taskId?: number }

const router = useRouter()
const toasts = ref<Toast[]>([])
let next = 1

function dismiss(id: number) {
  toasts.value = toasts.value.filter((t) => t.id !== id)
}

useServerEvents((e) => {
  if (e.type !== 'notify') return
  const t = { id: next++, title: e.title, body: e.body, taskId: e.taskId }
  toasts.value = [...toasts.value.slice(-2), t]
  // Phones show one toast at a time, so each clears sooner.
  setTimeout(() => dismiss(t.id), window.matchMedia('(max-width: 760px)').matches ? 5000 : 8000)
  showNotification(e.title, e.body, e.taskId ? () => router.push(`/tasks/${e.taskId}`) : undefined)
})

function open(t: Toast) {
  dismiss(t.id)
  if (t.taskId) router.push(`/tasks/${t.taskId}`)
}
</script>

<template>
  <div class="toast-stack" role="status" aria-live="polite">
    <div v-for="t in toasts" :key="t.id" class="toast-stack-item">
      <button class="toast-stack-body" type="button" @click="open(t)">
        <strong class="toast-stack-title">{{ t.title }}</strong>
        <span class="toast-stack-text">{{ t.body }}</span>
      </button>
      <button class="toast-stack-close" type="button" aria-label="Dismiss" @click="dismiss(t.id)">✕</button>
    </div>
  </div>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  right: var(--space-4);
  bottom: var(--space-4);
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: min(360px, calc(100vw - 2 * var(--space-4)));
  pointer-events: none;
}
.toast-stack-item {
  display: flex;
  align-items: flex-start;
  background: var(--color-text);
  color: var(--color-bg);
  pointer-events: auto;
}
.toast-stack-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-3);
  border: none;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.toast-stack-title { font-size: var(--text-sm); }
.toast-stack-text { font-size: var(--text-sm); opacity: 0.85; overflow-wrap: anywhere; }
/* Phones: one toast at a time, so the page stays readable. */
@media (max-width: 760px) {
  .toast-stack { left: var(--space-3); right: var(--space-3); bottom: var(--space-3); width: auto; }
  .toast-stack-item:not(:last-child) { display: none; }
}
.toast-stack-close { min-width: 36px; min-height: 36px; border: none; background: none; color: inherit; cursor: pointer; }
</style>
