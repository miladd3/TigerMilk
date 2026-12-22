<script setup lang="ts">
withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  type?: 'button' | 'submit'
  disabled?: boolean
}>(), { variant: 'secondary', type: 'button', disabled: false })
</script>

<template>
  <button class="base-button" :class="`base-button--${variant}`" :type="type" :disabled="disabled">
    <slot />
  </button>
</template>

<style scoped>
.base-button {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 6px 12px;
  border: 1px solid var(--color-text);
  background: var(--color-surface);
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, border-color 0.12s;

  &:hover:not(:disabled) { background: var(--color-select-soft); }
  &:disabled { opacity: 0.45; cursor: not-allowed; }
}
.base-button--primary {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  &:hover:not(:disabled) { background: color-mix(in srgb, var(--color-accent) 88%, black); }
}
.base-button--danger {
  border-color: var(--color-important);
  color: var(--color-important);
  &:hover:not(:disabled) { background: var(--color-important-soft); }
}
.base-button--ghost {
  border-color: transparent;
  background: transparent;
}
/* Tap targets on phones and touch screens (FRONTEND.md §7). */
@media (max-width: 760px), (pointer: coarse) {
  .base-button { min-height: 36px; }
}
</style>
