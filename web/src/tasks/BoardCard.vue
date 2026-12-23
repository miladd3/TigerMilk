<script setup lang="ts">
import { computed } from 'vue'
import { ACTION_LABEL, STATE_LABEL, WORKING, ago, clock } from '@/shared/format'
import type { TaskListItem } from '@shared/types'

/** One task on the board: what happens now, and what you do next. Its color comes from the column (--board-stage). */
const props = defineProps<{ task: TaskListItem; repoName?: string }>()

const failed = computed(() => props.task.state === 'failed')
const action = computed(() => (failed.value ? 'See what failed' : ACTION_LABEL[props.task.state]))
const queued = computed(() => props.task.run?.status === 'queued')
const working = computed(() => WORKING.includes(props.task.state) && !props.task.limitUntil && !queued.value)

const now = computed(() => {
  const t = props.task
  if (t.limitUntil) return `Paused until ${clock(t.limitUntil)}`
  if (t.state === 'blocked' && t.question) return t.question
  if (failed.value && t.error) return t.error
  if (!WORKING.includes(t.state)) return STATE_LABEL[t.state]
  if (queued.value) return 'Waiting to start'
  // A step of the repo's own goes by its name.
  const step = t.state === 'verifying' && t.run?.stage.startsWith('step:') ? t.run.stage.slice(5) : STATE_LABEL[t.state]
  return [step, t.attempts ? `try ${t.attempts + 1}` : '', t.run ? `started ${ago(t.run.startedAt)}` : ''].filter(Boolean).join(' · ')
})
</script>

<template>
  <RouterLink
    :to="`/tasks/${task.id}`"
    class="board-card"
    :class="{ 'board-card--waiting': action, 'board-card--failed': failed }"
  >
    <span class="board-card-title">{{ task.title }}</span>
    <span class="board-card-meta">#{{ task.id }}<template v-if="repoName"> · {{ repoName }}</template></span>
    <span class="board-card-now">
      <span v-if="working" class="board-card-pulse" aria-hidden="true" />
      <span class="board-card-now-text">{{ now }}</span>
    </span>
    <span v-if="action" class="board-card-action">{{ action }} <span aria-hidden="true">→</span></span>
  </RouterLink>
</template>

<style scoped>
.board-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text);
  text-decoration: none;
  &:hover { border-color: var(--board-stage); }
}
.board-card--waiting { border-color: transparent; background: var(--board-stage-soft); }
.board-card--failed { background: var(--color-important-soft); &:hover { border-color: var(--color-important); } }
.board-card-title { font-weight: 600; overflow-wrap: anywhere; }
.board-card-meta { font-size: var(--text-xs); color: var(--color-text-muted); }
.board-card-now { display: flex; align-items: baseline; gap: 6px; margin-top: var(--space-1); font-size: var(--text-sm); }
.board-card-now-text { min-width: 0; overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
.board-card-pulse { flex: none; width: 7px; height: 7px; background: var(--board-stage); animation: pulse 1.4s ease-in-out infinite; }
.board-card-action { margin-top: var(--space-1); color: var(--board-stage); font-size: var(--text-sm); font-weight: 700; }
.board-card--failed .board-card-action { color: var(--color-important); }
.board-card:hover .board-card-action { text-decoration: underline; text-underline-offset: 3px; }
</style>
