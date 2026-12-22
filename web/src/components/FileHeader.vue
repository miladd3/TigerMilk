<script setup lang="ts">
import ClassBadge from './ClassBadge.vue'
import type { ChangedFile } from '@shared/types'

defineProps<{ file: ChangedFile }>()
const emit = defineEmits<{ toggleClass: []; toggleReviewed: [] }>()
</script>

<template>
  <div class="file-header">
    <div class="file-header-row">
      <code class="file-header-path">{{ file.path }}</code>
      <button class="file-header-class" type="button" title="Click to change the class" @click="emit('toggleClass')">
        <ClassBadge :file-class="file.class" :source="file.classSource" />
      </button>
      <label class="file-header-reviewed" :class="{ 'file-header-reviewed--done': file.reviewed }">
        <input type="checkbox" :checked="file.reviewed" @change="emit('toggleReviewed')" />
        Reviewed
      </label>
    </div>
    <p v-if="file.summary && !file.why" class="file-header-summary">{{ file.summary }}</p>
    <p v-if="file.aiReason" class="file-header-reason">⚑ {{ file.aiReason }}</p>
  </div>
</template>

<style scoped>
.file-header {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.file-header-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.file-header-path { font-family: var(--font-name); font-size: var(--text-md); font-weight: 700; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 760px) { .file-header-path { flex-basis: 100%; } }
.file-header-class { padding: 0; border: none; background: none; cursor: pointer; }
.file-header-reviewed {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  user-select: none;
}
.file-header-reviewed--done { border-color: var(--color-ok); color: var(--color-ok); background: var(--color-ok-soft); }
@media (max-width: 760px), (pointer: coarse) {
  .file-header-class { display: inline-flex; align-items: center; min-height: 36px; }
  .file-header-reviewed { min-height: 36px; }
}
.file-header-summary { margin: 0; font-size: var(--text-sm); }
.file-header-reason {
  margin: 0;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-warn-soft);
  color: var(--color-warn);
  font-size: var(--text-sm);
}
</style>
