<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TaskDetail } from '@shared/types'
import { STATE_LABEL } from '@/shared/format'

/** A merged task: start the next one from here, carrying leftover review notes and the goal along. */
const props = defineProps<{ task: TaskDetail; busy?: boolean; error?: string | null }>()
const emit = defineEmits<{ followUp: [input: { text: string; picks: number[]; start: boolean }] }>()

const issues = computed(() => props.task.verify?.ai?.issues ?? [])
const picks = ref<number[]>([])
const text = ref('')
const startNow = ref(true)
const canSend = computed(() => !props.busy && (!!text.value.trim() || picks.value.length > 0))

function submit() {
  if (!canSend.value) return
  emit('followUp', { text: text.value.trim(), picks: [...picks.value], start: startNow.value })
}
</script>

<template>
  <section class="continue-card" aria-labelledby="continue-card-title">
    <h2 id="continue-card-title" class="continue-card-title">What next?</h2>
    <p class="continue-card-text">Start a follow-up task. It gets this task's goal as context and starts from the merged code.</p>

    <fieldset v-if="issues.length" class="continue-card-issues">
      <legend class="continue-card-legend">Leftover notes from the AI review</legend>
      <label v-for="(issue, i) in issues" :key="i" class="continue-card-issue">
        <input v-model="picks" class="continue-card-check" type="checkbox" :value="i">
        <span class="continue-card-issue-text">
          <code class="continue-card-file">{{ issue.file }}{{ issue.line ? `:${issue.line}` : '' }}</code>
          <span class="continue-card-severity" :class="`continue-card-severity--${issue.severity}`">{{ issue.severity }}</span>
          {{ issue.text }}
        </span>
      </label>
    </fieldset>

    <form class="continue-card-form" @submit.prevent="submit">
      <textarea
        v-model="text"
        class="continue-card-input"
        rows="3"
        :placeholder="issues.length ? 'And/or say what to do next…' : 'Say what to do next…'"
        aria-label="What to do next"
      />
      <div class="continue-card-row">
        <label class="continue-card-start">
          <input v-model="startNow" type="checkbox"> Start now
        </label>
        <button class="continue-card-send" type="submit" :disabled="!canSend">
          {{ picks.length && !text.trim() ? `Fix ${picks.length} note${picks.length === 1 ? '' : 's'}` : 'Continue' }}
        </button>
      </div>
      <p v-if="error" class="continue-card-error" role="alert">{{ error }}</p>
    </form>

    <div v-if="task.children.length" class="continue-card-children">
      <span class="continue-card-legend">Follow-ups</span>
      <RouterLink v-for="c in task.children" :key="c.id" class="continue-card-child" :to="`/tasks/${c.id}`">
        <span class="continue-card-child-id">#{{ c.id }}</span> {{ c.title }}
        <span class="continue-card-child-state">{{ STATE_LABEL[c.state] }}</span>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.continue-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 2px solid var(--color-select);
  background: var(--color-surface);
  min-width: 0;
}
.continue-card-title { margin: 0; font-size: var(--text-lg); }
.continue-card-text { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.continue-card-issues { margin: 0; padding: 0; border: none; display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
.continue-card-legend { padding: 0; margin-bottom: var(--space-1); font-weight: 700; font-size: var(--text-sm); }
.continue-card-issue {
  display: flex;
  gap: var(--space-2);
  align-items: flex-start;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  cursor: pointer;
  &:has(:checked) { border-color: var(--color-select); background: var(--color-select-soft); }
}
.continue-card-check { margin-top: 3px; flex: none; width: 16px; height: 16px; }
.continue-card-issue-text { min-width: 0; overflow-wrap: anywhere; }
.continue-card-file { font-family: var(--font-name); font-weight: 600; margin-right: var(--space-1); }
.continue-card-severity { margin-right: var(--space-1); padding: 0 4px; font-size: var(--text-xs); border: 1px solid currentColor; }
.continue-card-severity--blocker { color: var(--color-important); }
.continue-card-severity--minor { color: var(--color-text-muted); }
.continue-card-form { display: flex; flex-direction: column; gap: var(--space-2); }
.continue-card-input {
  width: 100%;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: 0;
  background: var(--color-bg);
  resize: vertical;
  font: inherit;
  &:focus { border-color: var(--color-select); }
}
.continue-card-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.continue-card-start { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm); min-height: 36px; }
.continue-card-send {
  min-height: 36px;
  padding: 0 var(--space-4);
  border: 1px solid var(--color-select);
  background: var(--color-select);
  color: var(--color-select-text);
  font-weight: 700;
  cursor: pointer;
  &:disabled { opacity: 0.5; cursor: default; }
}
.continue-card-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.continue-card-children { display: flex; flex-direction: column; gap: var(--space-1); }
.continue-card-child {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  color: var(--color-text);
  text-decoration: none;
  overflow-wrap: anywhere;
  &:hover { border-color: var(--color-text); }
}
.continue-card-child-id { color: var(--color-text-muted); font-family: var(--font-name); }
.continue-card-child-state { margin-left: auto; font-size: var(--text-xs); color: var(--color-text-muted); }

@media (max-width: 760px) {
  .continue-card { padding: var(--space-3); }
  .continue-card-send { min-height: 40px; }
}
</style>
