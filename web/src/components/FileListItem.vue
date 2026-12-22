<script setup lang="ts">
import { needsLook } from '@/lib/agents'
import type { ChangedFile } from '@shared/types'

defineProps<{ file: ChangedFile; active: boolean }>()
const emit = defineEmits<{ select: [] }>()
</script>

<template>
  <button
    class="file-list-item"
    :class="{ 'file-list-item--active': active, 'file-list-item--reviewed': file.reviewed }"
    type="button"
    :title="file.path"
    @click="emit('select')"
  >
    <span class="file-list-item-mark" :class="`file-list-item-mark--${file.class}`">{{ file.reviewed ? '✓' : '●' }}</span>
    <span class="file-list-item-name">
      <span class="file-list-item-base">{{ file.path.split('/').pop() }}</span>
      <span class="file-list-item-dir">{{ file.path.split('/').slice(0, -1).join('/') }}</span>
    </span>
    <span class="file-list-item-stats">
      <span v-if="needsLook(file)" class="file-list-item-unasked" title="Not asked for, or no agent wrote it">not asked</span>
      <span v-if="file.status === 'added'" class="file-list-item-new">new</span>
      <span class="file-list-item-add">+{{ file.additions }}</span>
      <span class="file-list-item-del">−{{ file.deletions }}</span>
    </span>
  </button>
</template>

<style scoped>
.file-list-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: 6px var(--space-3);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;

  &:hover { background: var(--color-select-soft); }
}
.file-list-item--active {
  background: var(--color-select);
  color: var(--color-select-text);

  &:hover { background: var(--color-select); }
  & .file-list-item-dir,
  & .file-list-item-add,
  & .file-list-item-del,
  & .file-list-item-new,
  & .file-list-item-mark { color: var(--color-select-text); }
  & .file-list-item-dir { opacity: 0.75; }
}
.file-list-item-mark { width: 12px; font-size: 10px; text-align: center; flex: none; }
.file-list-item-mark--important { color: var(--color-important); }
.file-list-item-mark--boring { color: var(--color-boring); }
.file-list-item--reviewed .file-list-item-mark { color: var(--color-ok); font-size: 12px; font-weight: 700; }
.file-list-item-name { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.file-list-item-base { font-family: var(--font-name); font-size: var(--text-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-list-item-dir { font-size: var(--text-xs); color: var(--color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-list-item-stats { display: flex; gap: 6px; font-family: var(--font-code); font-size: var(--text-xs); flex: none; }
.file-list-item-unasked { padding: 0 4px; background: var(--color-warn-soft); color: var(--color-warn); font-family: var(--font-ui); font-weight: 700; }
.file-list-item-new { color: var(--color-accent); font-family: var(--font-ui); font-weight: 600; }
.file-list-item-add { color: var(--color-ok); }
.file-list-item-del { color: var(--color-important); }
</style>
