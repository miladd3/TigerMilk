<script setup lang="ts">
import { computed } from 'vue'
import { STATE_LABEL, clock } from '@/shared/format'
import type { Task } from '@shared/types'

/** One task in a list on the home page: what it is, where it is, and what it waits for. */
const props = defineProps<{ task: Task; repoName?: string; working?: boolean }>()

const ACTION: Partial<Record<Task['state'], string>> = {
  awaiting_spec_approval: 'Approve spec',
  blocked: 'Answer',
  awaiting_review: 'Review',
  ready_to_merge: 'Merge',
  failed: 'Failed',
}
const action = computed(() => ACTION[props.task.state])
</script>

<template>
  <RouterLink :to="`/tasks/${task.id}`" class="task-row">
    <span class="task-row-id">#{{ task.id }}</span>
    <span class="task-row-text">
      <span class="task-row-title">{{ task.title }}</span>
      <span class="task-row-sub">
        <span v-if="repoName">{{ repoName }} · </span>
        <span v-if="working" class="task-row-pulse" aria-hidden="true" />
        <template v-if="task.limitUntil">Paused until {{ clock(task.limitUntil) }}</template>
        <template v-else>{{ STATE_LABEL[task.state] }}</template>
      </span>
    </span>
    <span
      v-if="action"
      class="task-row-action"
      :class="{ 'task-row-action--failed': task.state === 'failed' }"
    >{{ action }}</span>
  </RouterLink>
</template>

<style scoped>
.task-row {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-3);
  min-height: 52px;
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--color-border);
  color: var(--color-text);
  text-decoration: none;
  &:hover .task-row-title { text-decoration: underline; text-underline-offset: 3px; }
}
.task-row-id { font-family: var(--font-name); font-size: var(--text-xs); color: var(--color-text-muted); }
.task-row-text { display: flex; flex-direction: column; min-width: 0; }
.task-row-title { font-family: var(--font-name); font-size: var(--text-sm); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-row-sub { display: flex; align-items: center; gap: 4px; font-size: var(--text-xs); color: var(--color-text-muted); }
.task-row-pulse { width: 7px; height: 7px; background: var(--color-select); animation: task-row-pulse 1s steps(2) infinite; }
@keyframes task-row-pulse { 50% { opacity: 0.2; } }
.task-row-action {
  padding: 2px var(--space-2);
  background: var(--color-select);
  color: var(--color-select-text);
  font-size: var(--text-xs);
  font-weight: 700;
  white-space: nowrap;
}
.task-row-action--failed { background: var(--color-important); }
</style>
