<script setup lang="ts">
import { computed } from 'vue'
import { ago, clock } from '@/shared/format'
import type { Discussion } from '@shared/types'

/** One discussion in a list. `reason`: why it waits for you. */
const props = defineProps<{ discussion: Discussion; repoName?: string; reason?: string }>()

const status = computed(() => {
  const d = props.discussion
  if (d.status === 'running') return 'Answering…'
  if (d.status === 'waiting_limit') return `Paused until ${clock(d.limitUntil ?? 0)}`
  if (d.status === 'interrupted') return 'Interrupted'
  return ago(d.updatedAt)
})
</script>

<template>
  <RouterLink class="discussion-row" :to="`/discussions/${discussion.id}`">
    <span class="discussion-row-dot" :class="`discussion-row-dot--${discussion.status}`" aria-hidden="true" />
    <span class="discussion-row-title">{{ discussion.title }}</span>
    <span v-if="discussion.pr" class="discussion-row-pr" :class="`discussion-row-pr--${discussion.pr.state}`">PR #{{ discussion.pr.number }} {{ discussion.pr.state }}</span>
    <span class="discussion-row-sub"><template v-if="repoName">{{ repoName }} · </template>{{ status }}</span>
    <span v-if="reason" class="discussion-row-reason" :class="{ 'discussion-row-reason--failed': discussion.status === 'interrupted' }">{{ reason }}</span>
  </RouterLink>
</template>

<style scoped>
.discussion-row { display: flex; align-items: center; gap: var(--space-3); min-height: 44px; padding: 0 var(--space-4); color: var(--color-text); text-decoration: none; &:hover { background: var(--color-surface-2); } }
.discussion-row-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discussion-row-sub { flex: none; font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-row-pr { flex: none; font-size: var(--text-sm); color: var(--color-select); }
.discussion-row-pr--merged { color: var(--color-ok); }
.discussion-row-pr--closed { color: var(--color-text-muted); }
.discussion-row-reason { flex: none; padding: 2px var(--space-2); background: var(--color-select); color: var(--color-select-text); font-size: var(--text-xs); font-weight: 700; white-space: nowrap; }
.discussion-row-reason--failed { background: var(--color-important); }
.discussion-row-dot { flex: none; width: 7px; height: 7px; background: var(--color-border); }
.discussion-row-dot--running { background: var(--color-select); animation: discussion-row-pulse 1.4s ease-in-out infinite; }
.discussion-row-dot--waiting_limit { background: var(--color-warn); }
.discussion-row-dot--interrupted { background: var(--color-important); }
@keyframes discussion-row-pulse { 50% { opacity: 0.25; } }
@media (max-width: 760px) {
  /* Two lines: the title, then where and when. */
  .discussion-row { flex-wrap: wrap; align-content: center; gap: 0 var(--space-3); min-height: 56px; padding: var(--space-1) var(--space-2); }
  .discussion-row-title { flex-basis: 50%; }
  .discussion-row-sub { order: 1; flex-basis: 100%; padding-left: 19px; }
}
</style>
