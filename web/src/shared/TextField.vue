<script setup lang="ts">
defineOptions({ inheritAttrs: false })
defineProps<{ label: string; hint?: string }>()
const model = defineModel<string>({ required: true })
</script>

<template>
  <label class="text-field">
    <span class="text-field-label">{{ label }}</span>
    <input v-model="model" class="text-field-input" v-bind="$attrs" />
    <small v-if="hint" class="text-field-hint">{{ hint }}</small>
  </label>
</template>

<style scoped>
.text-field { display: flex; flex-direction: column; gap: 4px; }
.text-field-label { font-size: var(--text-sm); font-weight: 500; }
.text-field-input {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-family: var(--font-name);
  /* 16px: iOS zooms into anything smaller. */
  font-size: 16px;
  &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); }
}
.text-field-hint { color: var(--color-text-muted); font-size: var(--text-sm); }
</style>
