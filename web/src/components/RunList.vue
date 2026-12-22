<script setup lang="ts">
import RunLog from './RunLog.vue'
import { ago, clock, stageLabel } from '@/lib/format'
import type { Run, RunEvent, RunStatus } from '@shared/types'

defineProps<{
  runs: Run[]
  open: Set<number>
  logs: Map<number, RunEvent[]>
  logErrors: Map<number, string>
}>()
defineEmits<{ toggle: [runId: number] }>()

const STATUS: Record<Exclude<RunStatus, 'waiting_limit'>, string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

function statusText(r: Run): string {
  if (r.status === 'waiting_limit') return r.resumeAt ? `paused until ${clock(r.resumeAt)}` : 'paused for the plan limit'
  return STATUS[r.status]
}
</script>

<template>
  <section class="run-list" aria-labelledby="run-list-title">
    <h2 id="run-list-title" class="run-list-title">Runs</h2>
    <p v-if="!runs.length" class="run-list-empty">No runs yet.</p>
    <ul v-else class="run-list-items">
      <li v-for="r in runs" :key="r.id" class="run-list-item">
        <button
          class="run-list-toggle"
          type="button"
          :aria-expanded="open.has(r.id)"
          :aria-controls="`run-list-log-${r.id}`"
          @click="$emit('toggle', r.id)"
        >
          <span class="run-list-caret" aria-hidden="true">{{ open.has(r.id) ? '▾' : '▸' }}</span>
          <span class="run-list-stage">{{ stageLabel(r.stage) }}</span>
          <span class="run-list-agent">{{ r.noAgent ? 'factory' : r.agent }}</span>
          <span class="run-list-status" :class="`run-list-status--${r.status}`">{{ statusText(r) }}</span>
          <span v-if="r.attempt > 0" class="run-list-meta">attempt {{ r.attempt }}</span>
          <span class="run-list-meta">{{ r.tokens.toLocaleString() }} tokens</span>
          <span class="run-list-meta run-list-time">{{ ago(r.startedAt) }}</span>
        </button>
        <p v-if="r.error" class="run-list-error">{{ r.error }}</p>
        <RunLog
          v-if="open.has(r.id)"
          :id="`run-list-log-${r.id}`"
          class="run-list-log"
          :events="logs.get(r.id)"
          :error="logErrors.get(r.id)"
        />
      </li>
    </ul>
  </section>
</template>

<style scoped>
.run-list { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.run-list-title { margin: 0; font-size: var(--text-lg); }
.run-list-empty { margin: 0; color: var(--color-text-muted); }
.run-list-items {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}
.run-list-item {
  min-width: 0;
  & + & { border-top: 1px solid var(--color-border); }
}
.run-list-toggle {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-1) var(--space-3);
  width: 100%;
  min-height: 40px;
  padding: var(--space-2) var(--space-3);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}
.run-list-caret { width: 1em; color: var(--color-text-muted); }
.run-list-stage { font-weight: 600; }
.run-list-agent { font-family: var(--font-name); font-size: var(--text-sm); }
.run-list-status { font-size: var(--text-sm); }
.run-list-status--running { font-weight: 700; }
.run-list-status--done { color: var(--color-ok); }
.run-list-status--failed { color: var(--color-important); font-weight: 700; }
.run-list-status--waiting_limit { color: var(--color-warn); font-weight: 700; }
.run-list-status--queued, .run-list-status--cancelled { color: var(--color-text-muted); }
.run-list-meta { font-size: var(--text-sm); color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
.run-list-time { margin-left: auto; }
.run-list-error {
  margin: 0;
  padding: 0 var(--space-3) var(--space-2) calc(var(--space-3) + 1em + var(--space-3));
  color: var(--color-important);
  font-size: var(--text-sm);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.run-list-log { border-top: 1px solid var(--color-border); }
</style>
