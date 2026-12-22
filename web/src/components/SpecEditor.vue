<script setup lang="ts">
import { computed, ref } from 'vue'
import { specEdits } from '@/lib/spec'
import type { SpecDraft } from '@/composables/useTask'
import type { TaskSpec } from '@shared/types'

/**
 * The spec at its gate, editable in place: the goal, the criteria, and for each path in the touch map
 * whether it is Important (you review it), Boring (skimmed) or Don't touch (locked: the agent may not
 * change it). The human's edits go with the approval, or with a message asking for a new draft.
 */
const props = defineProps<{ spec: TaskSpec; disabled?: boolean }>()
const draft = defineModel<SpecDraft>({ required: true })
const emit = defineEmits<{ approve: []; reset: [] }>()

type Mark = 'important' | 'boring' | 'locked'
const MARKS: { id: Mark; label: string }[] = [
  { id: 'important', label: 'Important' },
  { id: 'boring', label: 'Boring' },
  { id: 'locked', label: "Don't touch" },
]

const edits = computed(() => specEdits(props.spec, draft.value))

function markOf(i: number): Mark {
  const t = draft.value.touchMap[i]
  return t.locked ? 'locked' : t.class
}
function setMark(i: number, m: Mark) {
  const touchMap = draft.value.touchMap.map((t, j) => {
    if (j !== i) return t
    return m === 'locked' ? { ...t, locked: true } : { ...t, locked: undefined, class: m }
  })
  draft.value = { ...draft.value, touchMap }
}
function setGoal(goal: string) { draft.value = { ...draft.value, goal } }
function setCriterion(i: number, text: string) {
  draft.value = { ...draft.value, criteria: draft.value.criteria.map((c, j) => (j === i ? text : c)) }
}
function dropCriterion(i: number) {
  draft.value = { ...draft.value, criteria: draft.value.criteria.filter((_, j) => j !== i) }
}
const newCriterion = ref('')
function addCriterion() {
  const c = newCriterion.value.trim()
  if (!c) return
  draft.value = { ...draft.value, criteria: [...draft.value.criteria, c] }
  newCriterion.value = ''
}
function dropPath(i: number) {
  draft.value = { ...draft.value, touchMap: draft.value.touchMap.filter((_, j) => j !== i) }
}
const newLock = ref('')
const lockError = ref('')
function addLock() {
  const path = newLock.value.trim().replace(/^\.?\//, '')
  if (!path) return
  if (path.split('/').includes('..')) return void (lockError.value = 'Use a path inside the repo.')
  if (draft.value.touchMap.some((t) => t.path === path)) return void (lockError.value = `${path} is already in the list.`)
  lockError.value = ''
  draft.value = { ...draft.value, touchMap: [...draft.value.touchMap, { path, why: 'Locked by you', class: 'important', locked: true }] }
  newLock.value = ''
}
/** Rows the agent did not propose (locks the human added) can be removed again. */
const proposed = computed(() => new Set(props.spec.touchMap.map((t) => t.path)))
</script>

<template>
  <section class="spec-editor" aria-labelledby="spec-editor-title">
    <header class="spec-editor-head">
      <h2 id="spec-editor-title" class="spec-editor-title">Goal, checklist and files</h2>
      <span class="spec-editor-hint">The build, the locks and your review follow these. Edit anything.</span>
      <span v-if="edits.length" class="spec-editor-count" role="status">
        {{ edits.length }} edit{{ edits.length === 1 ? '' : 's' }}
        <button class="spec-editor-reset" type="button" :disabled="disabled" @click="emit('reset')">Undo all</button>
      </span>
    </header>

    <div class="spec-editor-block">
      <label class="spec-editor-label" for="spec-editor-goal">Goal</label>
      <textarea
        id="spec-editor-goal"
        class="spec-editor-input spec-editor-goal"
        rows="2"
        :value="draft.goal"
        :disabled="disabled"
        @input="setGoal(($event.target as HTMLTextAreaElement).value)"
      />
    </div>

    <div class="spec-editor-block">
      <span class="spec-editor-label" id="spec-editor-criteria">Done when</span>
      <ul class="spec-editor-criteria" aria-labelledby="spec-editor-criteria">
        <li v-for="(c, i) in draft.criteria" :key="i" class="spec-editor-criterion">
          <input
            class="spec-editor-input"
            :value="c"
            :disabled="disabled"
            :aria-label="`Criterion ${i + 1}`"
            @input="setCriterion(i, ($event.target as HTMLInputElement).value)"
          >
          <button class="spec-editor-x" type="button" :disabled="disabled" :aria-label="`Drop criterion ${i + 1}`" @click="dropCriterion(i)">×</button>
        </li>
      </ul>
      <form class="spec-editor-add" @submit.prevent="addCriterion">
        <input v-model="newCriterion" class="spec-editor-input" placeholder="Add a criterion" aria-label="New criterion" :disabled="disabled">
        <button class="spec-editor-add-button" type="submit" :disabled="disabled || !newCriterion.trim()">Add</button>
      </form>
    </div>

    <div class="spec-editor-block">
      <span class="spec-editor-label">Files it will touch</span>
      <p class="spec-editor-note">Important files are the ones you review line by line. Don't touch locks a path: Factory reverts any change the agent makes to it.</p>
      <ul class="spec-editor-paths">
        <li v-for="(t, i) in draft.touchMap" :key="t.path" class="spec-editor-path" :class="{ 'spec-editor-path--locked': t.locked }">
          <div class="spec-editor-path-name">
            <code class="spec-editor-code">{{ t.path }}</code>
            <span v-if="t.why" class="spec-editor-why">{{ t.why }}</span>
          </div>
          <div class="spec-editor-marks" role="radiogroup" :aria-label="`How to treat ${t.path}`">
            <button
              v-for="m in MARKS"
              :key="m.id"
              type="button"
              role="radio"
              class="spec-editor-mark"
              :class="[`spec-editor-mark--${m.id}`, { 'spec-editor-mark--on': markOf(i) === m.id }]"
              :aria-checked="markOf(i) === m.id"
              :disabled="disabled"
              @click="setMark(i, m.id)"
            >{{ m.label }}</button>
            <button
              v-if="!proposed.has(t.path)"
              class="spec-editor-x"
              type="button"
              :disabled="disabled"
              :aria-label="`Remove ${t.path}`"
              @click="dropPath(i)"
            >×</button>
          </div>
        </li>
      </ul>
      <form class="spec-editor-add" @submit.prevent="addLock">
        <input
          v-model="newLock"
          class="spec-editor-input spec-editor-code-input"
          placeholder="Lock another path or glob, e.g. db/migrations/**"
          aria-label="Path or glob to lock"
          :disabled="disabled"
        >
        <button class="spec-editor-add-button" type="submit" :disabled="disabled || !newLock.trim()">Lock</button>
      </form>
      <p v-if="lockError" class="spec-editor-error" role="alert">{{ lockError }}</p>
    </div>

    <footer class="spec-editor-foot">
      <button class="spec-editor-approve" type="button" :disabled="disabled || !draft.goal.trim()" @click="emit('approve')">
        {{ edits.length ? 'Approve with your edits' : 'Approve spec' }}
      </button>
      <span class="spec-editor-hint">Or ask and change things below.</span>
    </footer>
  </section>
</template>

<style scoped>
.spec-editor {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
  border: 2px solid var(--color-text);
  background: var(--color-surface);
  min-width: 0;
}
.spec-editor-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2) var(--space-3); }
.spec-editor-title { margin: 0; font-size: var(--text-lg); }
.spec-editor-hint { font-size: var(--text-sm); color: var(--color-text-muted); }
.spec-editor-count {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-2);
  background: var(--color-select-soft);
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: 700;
}
.spec-editor-reset { padding: 0; border: none; background: none; font-size: var(--text-xs); text-decoration: underline; cursor: pointer; }
.spec-editor-block { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.spec-editor-label { font-weight: 700; font-size: var(--text-sm); }
.spec-editor-note { margin: 0; font-size: var(--text-xs); color: var(--color-text-muted); }
.spec-editor-input {
  width: 100%;
  min-height: 32px;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: 0;
  background: var(--color-surface);
  font: inherit;
  &:focus { border-color: var(--color-text); }
}
.spec-editor-goal { resize: vertical; }
.spec-editor-criteria { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-1); }
.spec-editor-criterion { display: flex; gap: var(--space-1); }
.spec-editor-x {
  flex: none;
  width: 32px;
  min-height: 32px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-muted);
  cursor: pointer;
  &:hover:not(:disabled) { color: var(--color-important); border-color: var(--color-important); }
}
.spec-editor-add { display: flex; gap: var(--space-1); }
.spec-editor-add-button {
  flex: none;
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-text);
  background: var(--color-surface);
  font-weight: 600;
  cursor: pointer;
  &:disabled { opacity: 0.5; cursor: default; }
}
.spec-editor-paths { margin: 0; padding: 0; list-style: none; border: 1px solid var(--color-border); }
.spec-editor-path {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-2) var(--space-3);
  & + & { border-top: 1px solid var(--color-border); }
}
.spec-editor-path--locked { background: var(--color-select-soft); }
.spec-editor-path-name { display: flex; flex-direction: column; min-width: 0; flex: 1 1 220px; }
.spec-editor-code { font-family: var(--font-name); font-size: var(--text-sm); font-weight: 600; overflow-wrap: anywhere; }
.spec-editor-code-input { font-family: var(--font-name); font-size: var(--text-sm); }
.spec-editor-why { font-size: var(--text-xs); color: var(--color-text-muted); overflow-wrap: anywhere; }
.spec-editor-marks { display: flex; gap: 0; flex: none; }
.spec-editor-mark {
  min-height: 30px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: 600;
  cursor: pointer;
  & + & { border-left: none; }
  &:hover:not(:disabled) { color: var(--color-text); }
}
.spec-editor-mark--on.spec-editor-mark--important { background: var(--color-important); border-color: var(--color-important); color: var(--color-accent-text); }
.spec-editor-mark--on.spec-editor-mark--boring { background: var(--color-boring); border-color: var(--color-boring); color: var(--color-accent-text); }
.spec-editor-mark--on.spec-editor-mark--locked { background: var(--color-select); border-color: var(--color-select); color: var(--color-select-text); }
.spec-editor-marks .spec-editor-x { margin-left: var(--space-1); min-height: 30px; }
.spec-editor-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.spec-editor-foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.spec-editor-approve {
  min-height: 36px;
  padding: 0 var(--space-4);
  border: 1px solid var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 700;
  cursor: pointer;
  &:hover:not(:disabled) { background: color-mix(in srgb, var(--color-accent) 88%, black); }
  &:disabled { opacity: 0.5; cursor: default; }
}

@media (max-width: 760px) {
  .spec-editor { padding: var(--space-3); }
  .spec-editor-input, .spec-editor-x, .spec-editor-add-button, .spec-editor-mark, .spec-editor-reset { min-height: 36px; }
  .spec-editor-x { width: 36px; }
  .spec-editor-marks { width: 100%; }
  .spec-editor-mark { flex: 1; }
  .spec-editor-approve { min-height: 40px; flex: 1; }
}
</style>
