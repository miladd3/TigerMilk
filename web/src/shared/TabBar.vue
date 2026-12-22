<script setup lang="ts">
// Segmented switch. Place it inside the region it controls, so its scope is obvious.
export interface TabItem {
  id: string
  label: string
  count?: number
}

defineProps<{ tabs: TabItem[] }>()
const active = defineModel<string>({ required: true })
</script>

<template>
  <div class="tab-bar" role="tablist">
    <button
      v-for="t in tabs"
      :key="t.id"
      class="tab-bar-tab"
      :class="{ 'tab-bar-tab--active': t.id === active }"
      type="button"
      role="tab"
      :aria-selected="t.id === active"
      @click="active = t.id"
    >
      {{ t.label }}
      <span v-if="t.count !== undefined" class="tab-bar-count">{{ t.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.tab-bar {
  display: grid;
  grid-auto-columns: 1fr;
  grid-auto-flow: column;
  border: 1px solid var(--color-border);
}
.tab-bar-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px var(--space-2);
  border: none;
  background: var(--color-surface);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  cursor: pointer;

  & + & { border-left: 1px solid var(--color-border); }
  &:hover { color: var(--color-text); background: var(--color-select-soft); }
}
.tab-bar-tab--active,
.tab-bar-tab--active:hover {
  background: var(--color-select);
  color: var(--color-select-text);
}
.tab-bar-count {
  font-size: var(--text-xs);
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}
/* Tap targets on phones and touch screens (FRONTEND.md §7). */
@media (max-width: 760px), (pointer: coarse) {
  .tab-bar-tab { min-height: 36px; }
}
</style>
