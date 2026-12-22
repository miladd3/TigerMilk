<script setup lang="ts">
import type { ClassSource, FileClass } from '@shared/types'

defineProps<{ fileClass: FileClass; source?: ClassSource }>()

const SOURCE_TEXT: Record<ClassSource, string> = { rule: 'by rule', default: 'by default', ai: 'flagged by AI', human: 'set by you', generated: 'generated' }
const NAME: Record<FileClass, string> = { important: 'Important', boring: 'Boring' }
</script>

<template>
  <span class="class-badge" :class="`class-badge--${fileClass}`">
    <span class="class-badge-dot" />
    {{ NAME[fileClass] }}
    <span v-if="source" class="class-badge-source">{{ SOURCE_TEXT[source] }}</span>
  </span>
</template>

<style scoped>
.class-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border: 1px solid currentColor;
  font-size: var(--text-sm);
  font-weight: 600;
}
.class-badge-dot { width: 6px; height: 6px; background: currentColor; }
.class-badge-source { font-weight: 400; opacity: 0.8; }
.class-badge--important { color: var(--color-important); background: var(--color-important-soft); }
.class-badge--boring { color: var(--color-boring); background: var(--color-surface-2); }
</style>
