<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import type { RunEvent } from '@shared/types'

const props = defineProps<{ events?: RunEvent[]; error?: string }>()

const box = ref<HTMLElement>()

function atBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 24
}

function toBottom() {
  if (box.value) box.value.scrollTop = box.value.scrollHeight
}

onMounted(toBottom)

// Runs before the DOM update, so "was at the bottom" is measured on the old content.
watch(() => props.events?.length ?? 0, async (n, old) => {
  const el = box.value
  const follow = !el || !old || atBottom(el)
  await nextTick()
  if (follow && n) toBottom()
})
</script>

<template>
  <div ref="box" class="run-log" role="log" aria-label="Run log">
    <p v-if="error" class="run-log-line run-log-line--error">Could not load the log: {{ error }}</p>
    <p v-else-if="!events" class="run-log-empty">Loading…</p>
    <p v-else-if="!events.length" class="run-log-empty">No output yet.</p>
    <p
      v-for="ev in events ?? []"
      :key="ev.id"
      class="run-log-line"
      :class="`run-log-line--${ev.kind}`"
    >{{ ev.text }}</p>
  </div>
</template>

<style scoped>
.run-log {
  max-height: 360px;
  overflow: auto;
  padding: var(--space-2) var(--space-3);
  background: var(--color-surface-2);
  font-family: var(--font-code);
  font-size: var(--text-xs);
  line-height: 1.5;
}
.run-log-line {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.run-log-line--tool, .run-log-line--status { color: var(--color-text-muted); }
.run-log-line--error { color: var(--color-important); }
.run-log-empty { margin: 0; color: var(--color-text-muted); }
</style>
