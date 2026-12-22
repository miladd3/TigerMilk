<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import type { DiscussionDetail } from '@shared/types'

/** The discussion's open pull request: checks, review, merge, in that order. */
const props = defineProps<{ discussion: DiscussionDetail; busy?: boolean }>()
const emit = defineEmits<{ update: []; recheck: []; merge: [] }>()

const checks = computed(() => props.discussion.checks)
const CHECKS = { running: 'Checks running…', passed: 'Checks passed', failed: 'Checks failed', stopped: 'Checks stopped' }
const checksText = computed(() => (checks.value?.status === 'passed' && !checks.value.results.length ? 'No checks set up' : CHECKS[checks.value?.status ?? 'stopped']))
const failed = computed(() => checks.value?.results.find((r) => !r.ok))
const reviewText = computed(() => {
  const d = props.discussion
  return d.approval === 'approved' ? 'You approved the code' : d.approval ? 'You asked for changes' : d.reviewOff ? 'Review is off' : 'Waits for your review'
})
const working = computed(() => props.discussion.status !== 'idle' && props.discussion.status !== 'interrupted')
const canMerge = computed(() => checks.value?.status === 'passed' && (props.discussion.reviewOff || props.discussion.approval === 'approved') && !props.discussion.unpushed && !working.value)
</script>

<template>
  <section v-if="discussion.pr" class="discussion-pull" aria-label="Pull request">
    <div class="discussion-pull-facts">
      <a class="discussion-pull-link" :href="discussion.pr.url" target="_blank" rel="noopener">PR #{{ discussion.pr.number }}</a>
      <span class="discussion-pull-fact" :class="`discussion-pull-fact--${checks?.status}`">{{ checksText }}</span>
      <span class="discussion-pull-fact" :class="{ 'discussion-pull-fact--passed': discussion.approval === 'approved' }">{{ reviewText }}</span>
    </div>
    <details v-if="failed" class="discussion-pull-output">
      <summary class="discussion-pull-output-head"><code>{{ failed.command }}</code> failed (exit {{ failed.exitCode }})</summary>
      <pre class="discussion-pull-output-text">{{ failed.output }}</pre>
    </details>
    <p v-if="discussion.unpushed" class="discussion-pull-note">There is newer code here that the pull request doesn't have.</p>
    <div class="discussion-pull-actions">
      <BaseButton v-if="discussion.unpushed" variant="primary" class="discussion-pull-button" :disabled="busy || working" @click="emit('update')">Update PR</BaseButton>
      <template v-else>
        <RouterLink v-if="discussion.reviewKey" class="discussion-pull-button discussion-pull-review" :class="{ 'discussion-pull-review--next': !discussion.approval && !discussion.reviewOff }" :to="`/review?key=${encodeURIComponent(discussion.reviewKey)}`">Open review</RouterLink>
        <BaseButton v-if="checks?.status === 'failed' || checks?.status === 'stopped'" class="discussion-pull-button" :disabled="busy || working" @click="emit('recheck')">Run checks again</BaseButton>
      </template>
      <BaseButton :variant="canMerge ? 'primary' : 'secondary'" class="discussion-pull-button" :disabled="busy || !canMerge" @click="emit('merge')">Merge</BaseButton>
    </div>
  </section>
</template>

<style scoped>
.discussion-pull { display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-3) var(--space-4); border: 2px solid var(--color-text); background: var(--color-surface); }
.discussion-pull-facts { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1) var(--space-4); }
.discussion-pull-link { font-family: var(--font-name); font-weight: 700; color: var(--color-text); }
.discussion-pull-fact { font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-pull-fact--passed { color: var(--color-ok); font-weight: 700; }
.discussion-pull-fact--failed { color: var(--color-important); font-weight: 700; }
.discussion-pull-fact--running { color: var(--color-select); font-weight: 700; }
.discussion-pull-output { font-size: var(--text-sm); min-width: 0; }
.discussion-pull-output-head { cursor: pointer; overflow-wrap: anywhere; }
.discussion-pull-output-text { max-height: 260px; margin: var(--space-2) 0 0; padding: var(--space-2); background: var(--color-surface-2); overflow: auto; }
.discussion-pull-note { margin: 0; font-size: var(--text-sm); }
.discussion-pull-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.discussion-pull-button { min-height: 36px; padding: 0 var(--space-4); }
.discussion-pull-review {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--color-text);
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: 500;
  text-decoration: none;
  &:hover { background: var(--color-select-soft); }
}
.discussion-pull-review--next, .discussion-pull-review--next:hover { background: var(--color-accent); color: var(--color-accent-text); }
</style>
