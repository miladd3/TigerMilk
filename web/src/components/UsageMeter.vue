<script setup lang="ts">
import { computed } from 'vue'
import { clock } from '@/lib/format'
import type { UsageReport } from '@shared/types'

const props = defineProps<{ usage: UsageReport }>()

const rows = computed(() => props.usage.providers.filter((p) => p.available || p.pausedUntil))
</script>

<template>
  <div class="usage-meter" aria-label="Plan usage">
    <p v-if="rows.length === 0" class="usage-meter-empty">No agent logged in</p>
    <div
      v-for="p in rows"
      :key="p.provider"
      class="usage-meter-row"
      :class="{ 'usage-meter-row--paused': p.pausedUntil }"
    >
      <span class="usage-meter-name">{{ p.provider }}</span>
      <span v-if="p.pausedUntil" class="usage-meter-paused">paused until {{ clock(p.pausedUntil) }}</span>
      <template v-else>
        <span class="usage-meter-bar" :style="{ '--usage': `${p.utilization ?? 0}%`, '--reserve': `${usage.reserveForReview}%` }">
          <span class="usage-meter-fill" />
          <span class="usage-meter-reserve" />
        </span>
        <span class="usage-meter-value">{{ p.utilization === undefined ? '–' : `${Math.round(p.utilization)}%` }}</span>
        <span v-if="p.utilization !== undefined && p.utilizationSource === 'estimate'" class="usage-meter-estimate">est.</span>
      </template>
      <span v-if="p.runningBackground + p.runningInteractive > 0" class="usage-meter-running">{{ p.runningBackground + p.runningInteractive }} running</span>
    </div>
  </div>
</template>

<style scoped>
.usage-meter { display: flex; gap: var(--space-4); align-items: center; font-size: var(--text-xs); }
.usage-meter-empty { margin: 0; color: var(--color-text-muted); }
.usage-meter-row { display: flex; align-items: center; gap: var(--space-2); white-space: nowrap; }
.usage-meter-name { font-family: var(--font-name); font-weight: 700; }
.usage-meter-bar {
  position: relative;
  width: 64px;
  height: 8px;
  border: 1px solid var(--color-text);
}
.usage-meter-fill { position: absolute; inset: 0 auto 0 0; width: var(--usage); background: var(--color-text); }
/* The tick where background runs stop: the rest is kept for Ask and flow. */
.usage-meter-reserve { position: absolute; top: -3px; bottom: -3px; left: var(--reserve); width: 2px; background: var(--color-warn); }
.usage-meter-value { font-variant-numeric: tabular-nums; min-width: 3ch; }
.usage-meter-estimate { color: var(--color-text-muted); }
.usage-meter-paused { color: var(--color-warn); font-weight: 700; }
.usage-meter-running { color: var(--color-text-muted); }
</style>
