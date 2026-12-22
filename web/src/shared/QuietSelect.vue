<script setup lang="ts">
/** A choice that reads as plain text until you point at it. Options go in the slot. */
defineProps<{ label: string }>()
const value = defineModel<string | number>({ required: true })
</script>

<template>
  <span class="quiet-select">
    <select v-model="value" class="quiet-select-input" :aria-label="label"><slot /></select>
    <svg class="quiet-select-arrow" viewBox="0 0 10 6" aria-hidden="true"><path d="m1 1 4 4 4-4" /></svg>
  </span>
</template>

<style scoped>
.quiet-select { position: relative; display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
.quiet-select-input {
  min-width: 0;
  max-width: 100%;
  min-height: 32px;
  padding: 0 22px 0 var(--space-2);
  border: none;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  appearance: none;
  field-sizing: content;
  cursor: pointer;
  &:hover { background: var(--color-surface-2); color: var(--color-text); }
  & :deep(option), & :deep(optgroup) { background: var(--color-surface); color: var(--color-text); }
}
.quiet-select-arrow { position: absolute; right: 8px; width: 8px; fill: none; stroke: var(--color-text-muted); stroke-width: 1.5; pointer-events: none; }
@media (max-width: 760px), (pointer: coarse) {
  .quiet-select-input { min-height: 36px; }
}
</style>
