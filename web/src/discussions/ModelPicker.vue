<script setup lang="ts">
import { CLAUDE_MODELS, EFFORTS } from '@shared/models'

/** Which Claude model answers, and how hard it thinks. Empty = the default. */
const model = defineModel<string>('model', { required: true })
const effort = defineModel<string>('effort', { required: true })
</script>

<template>
  <span class="model-picker">
    <select v-model="model" class="model-picker-select" aria-label="Model">
      <option value="">default model</option>
      <option v-for="m in CLAUDE_MODELS" :key="m" :value="m">{{ m }}</option>
    </select>
    <select v-model="effort" class="model-picker-select" aria-label="Effort">
      <option value="">default effort</option>
      <option v-for="e in EFFORTS" :key="e" :value="e">{{ e }} effort</option>
    </select>
  </span>
</template>

<style scoped>
.model-picker { display: inline-flex; gap: var(--space-2); }
.model-picker-select { min-width: 0; min-height: 36px; padding: 0 var(--space-2); border: 1px solid var(--color-border); background: var(--color-surface-2); font-family: var(--font-name); font-size: var(--text-sm); }
</style>
