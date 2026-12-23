<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import type { Decision, Review } from '@shared/types'

const props = defineProps<{ review: Review; reviewedCount: number; requiredCount: number; canApprove: boolean; waitingForAi?: boolean; error?: string | null; openFixes?: number; previewable?: boolean }>()
const emit = defineEmits<{ decide: [decision: Decision, comment?: string]; retry: [] }>()

const expanded = ref(false)
const changesOpen = ref(false)
const comment = ref('')
const commentInput = ref<HTMLTextAreaElement>()

const title = computed(() => props.review.commits.at(-1)?.subject ?? props.review.ref.head)
const aiState = computed(() => {
  const r = props.review
  if (r.aiStatus === 'error') return 'error'
  return r.aiStatus === 'pending' ? 'pending' : 'done'
})
/** A later pass failed: the summary is there, but not everything else. */
const failed = computed(() => {
  const r = props.review
  if (r.aiStatus !== 'done') return null
  if (r.notesStatus === 'error') return 'The explanations of the changes failed.'
  return r.scopeStatus === 'error' ? 'The check against what you asked for failed.' : null
})
const meta = computed(() => {
  const r = props.review
  const head = r.pr ? `PR #${r.pr.number}` : r.ref.head.replace(/^refs\/(tigermilk|factory)\/pr\//, 'PR #')
  return `${head} into ${r.ref.base}, ${r.files.length} file${r.files.length === 1 ? '' : 's'}`
})
const progress = computed(() => {
  if (props.waitingForAi) return 'Checking which files are important…'
  if (props.review.gate === 'off') return 'Review gate is off'
  const what = props.review.gate === 'all' ? 'files' : 'important files'
  return `${props.reviewedCount} of ${props.requiredCount} ${what} reviewed`
})

async function openChanges() {
  changesOpen.value = true
  await nextTick()
  commentInput.value?.focus()
}
function sendChanges() {
  emit('decide', 'changes_requested', comment.value.trim() || undefined)
  changesOpen.value = false
  comment.value = ''
}
</script>

<template>
  <header class="review-header">
    <RouterLink to="/" class="review-header-home" aria-label="Tigermilk home">T</RouterLink>

    <div class="review-header-titles">
      <h1 class="review-header-title">{{ title }}</h1>
      <p class="review-header-summary" :class="{ 'review-header-summary--open': expanded }">
        <span class="review-header-meta">{{ meta }}</span>
        <template v-if="review.overview">
          <span class="review-header-overview">{{ review.overview.overall }}</span>
        </template>
        <span v-else-if="aiState === 'pending'" class="review-header-ai">Summarizing the change…</span>
        <span v-else-if="aiState === 'error'" class="review-header-ai review-header-ai--error">
          Summary failed.
          <button class="review-header-link" type="button" @click="emit('retry')">Try again</button>
        </span>
      </p>
      <div class="review-header-links">
        <button v-if="review.overview" class="review-header-link" type="button" @click="expanded = !expanded">{{ expanded ? 'Less' : 'More' }}</button>
        <span v-if="failed" class="review-header-failed">{{ failed }} <button class="review-header-link" type="button" @click="emit('retry')">Try again</button></span>
        <RouterLink v-if="review.taskId" class="review-header-link" :to="`/tasks/${review.taskId}`">Task #{{ review.taskId }}</RouterLink>
        <RouterLink v-if="review.discussionId" class="review-header-link" :to="`/discussions/${review.discussionId}`">Discussion</RouterLink>
        <a v-if="review.pr" class="review-header-link" :href="review.pr.url" target="_blank" rel="noopener">PR #{{ review.pr.number }} on GitHub</a>
      </div>
    </div>

    <div class="review-header-actions">
      <span class="review-header-progress" :class="{ 'review-header-progress--done': canApprove }">{{ progress }}</span>
      <span
        v-if="review.approval"
        class="review-header-decision"
        :class="`review-header-decision--${review.approval.decision}`"
      >{{ review.approval.decision === 'approved' ? 'Approved' : 'Changes requested' }}</span>
      <RouterLink v-if="review.taskId && previewable" class="review-header-preview" :to="`/tasks/${review.taskId}/preview`">Preview</RouterLink>
      <BaseButton variant="danger" @click="openChanges">Request changes<template v-if="openFixes"> ({{ openFixes }})</template></BaseButton>
      <BaseButton
        variant="primary"
        :disabled="!canApprove || !!openFixes"
        :title="openFixes ? 'Send or remove your open fixes first' : canApprove ? '' : waitingForAi ? 'Waiting for the AI to flag risky files' : 'Mark the required files reviewed first'"
        @click="emit('decide', 'approved')"
      >Approve</BaseButton>
    </div>

    <div
      v-if="review.aiStatus === 'pending'"
      class="review-header-busy"
      role="progressbar"
      aria-label="Finding the important files"
    />

    <p v-if="error" class="review-header-error">{{ error }}</p>

    <form v-if="changesOpen" class="review-header-changes" @submit.prevent="sendChanges">
      <label class="review-header-changes-label" for="review-header-comment">
        What should change?{{ review.taskId || review.discussionId ? ` The agent gets this${openFixes ? `, your ${openFixes} fix${openFixes === 1 ? '' : 'es'}` : ''}${review.taskId ? ' and your Ask notes' : ''}.` : '' }}
      </label>
      <textarea id="review-header-comment" ref="commentInput" v-model="comment" class="review-header-changes-input" rows="3" />
      <div class="review-header-changes-actions">
        <BaseButton @click="changesOpen = false">Cancel</BaseButton>
        <BaseButton type="submit" variant="danger">Send</BaseButton>
      </div>
    </form>
  </header>
</template>

<style scoped>
.review-header {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-2) var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.review-header-home {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  background: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 800;
  text-decoration: none;
}
.review-header-titles { display: flex; flex-direction: column; min-width: 0; }
.review-header-title {
  margin: 0;
  font-family: var(--font-name);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review-header-summary {
  margin: 0;
  max-width: 120ch;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review-header-summary--open { white-space: normal; }
.review-header-meta { color: var(--color-text); }
.review-header-meta::after { content: '. '; }
.review-header-ai { animation: pulse 1.4s ease-in-out infinite; }
.review-header-ai--error { color: var(--color-important); animation: none; }
.review-header-failed { font-size: var(--text-sm); color: var(--color-important); }
.review-header-links { display: flex; gap: var(--space-3); flex-wrap: wrap; }
.review-header-link {
  padding: 0;
  border: none;
  background: none;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-text);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.review-header-actions { display: flex; align-items: center; gap: var(--space-3); }
.review-header-preview {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-text);
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: 600;
  text-decoration: none;
  &:hover { background: var(--color-select-soft); }
}
.review-header-progress { font-size: var(--text-sm); color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
.review-header-progress--done { color: var(--color-ok); }
.review-header-decision { font-size: var(--text-sm); font-weight: 700; }
.review-header-decision--approved { color: var(--color-ok); }
.review-header-decision--changes_requested { color: var(--color-important); }
.review-header-error { grid-column: 1 / -1; margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.review-header-changes { grid-column: 1 / -1; display: flex; flex-direction: column; gap: var(--space-2); }
.review-header-changes-label { font-size: var(--text-sm); font-weight: 600; }
.review-header-changes-input {
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-size: var(--text-sm);
  resize: vertical;
  &:focus { outline: none; border-color: var(--color-important); box-shadow: inset 0 0 0 1px var(--color-important); }
}
.review-header-changes-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }

/* Runs along the header's bottom edge while the AI decides which files are important. */
.review-header-busy {
  position: absolute;
  inset: auto 0 -1px 0;
  height: 3px;
  overflow: hidden;
  background: var(--color-select-soft);

  &::after {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 35%;
    background: var(--color-select);
    animation: review-header-busy 1.3s ease-in-out infinite;
  }
}
@keyframes review-header-busy {
  from { transform: translateX(-100%); }
  to { transform: translateX(290%); }
}

@media (max-width: 760px), (pointer: coarse) {
  .review-header-home { width: 36px; height: 36px; }
  .review-header-link { display: inline-flex; align-items: center; min-height: 36px; }
}

@media (max-width: 900px) {
  .review-header { grid-template-columns: auto minmax(0, 1fr); }
  .review-header-actions { grid-column: 1 / -1; flex-wrap: wrap; }
}
@media (max-width: 760px) {
  .review-header { gap: var(--space-2) var(--space-3); padding: var(--space-2) var(--space-3); }
  .review-header-title { font-size: var(--text-md); }
  .review-header-progress { flex-basis: 100%; }
  .review-header-actions { gap: var(--space-2); }
  .review-header-actions :deep(.base-button), .review-header-preview { min-height: 36px; }
}
</style>
