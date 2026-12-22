<script setup lang="ts">
// Why a file is part of the change, always in view above its code. A new file also lists its key behaviors here.
import { computed, ref } from 'vue'
import BaseButton from './BaseButton.vue'
import NoteText from './NoteText.vue'
import FileAsked from './FileAsked.vue'
import { loadFlag, saveFlag } from '@/lib/prefs'
import { whyTitle } from '@/lib/why'
import type { ExplainKind } from '@/composables/useExplain'
import type { AgentPrompt, ChangedFile, Review } from '@shared/types'

const props = defineProps<{
  file: ChangedFile
  /** The review's AI passes are still writing this file's why, or its notes. */
  pending: Record<ExplainKind, boolean>
  /** Asked for by hand and running now. */
  busy: Record<ExplainKind, boolean>
  error: Record<ExplainKind, string | null>
  /** What the human asked the coding agent (empty: not known). */
  prompts: AgentPrompt[]
  promptSource: Review['promptSource']
}>()
const emit = defineEmits<{ explain: [kind: ExplainKind]; reveal: [line: number]; ask: [] }>()

const PREF = 'why-collapsed'
const collapsed = ref(loadFlag(PREF))
function toggle() {
  collapsed.value = !collapsed.value
  saveFlag(PREF, collapsed.value)
}

const isNew = computed(() => props.file.status === 'added')
/** The main explanation of this file is here, so it gets more room. */
const large = computed(() => isNew.value && props.file.class === 'important')
const points = computed(() => (isNew.value ? props.file.notes?.notes ?? [] : []))
const pointsOpen = !matchMedia('(max-width: 760px)').matches

const canExplain = computed(() => !props.file.generated && !props.file.notes && !props.pending.notes
  && (isNew.value || props.file.blockCount > 0))

const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`
/** How many of an edited file's changes have a note. */
const coverage = computed(() => {
  const n = props.file.notes
  if (isNew.value || !n) return null
  const explained = n.notes.reduce((sum, x) => sum + x.blocks.length, 0)
  const missed = props.file.blockCount - explained - n.skipped.length
  return { explained, text: [
    explained ? `${changes(explained)} explained` : '',
    missed > 0 ? `${missed} not explained` : '',
    n.skipped.length ? `${n.skipped.length} obvious` : '',
  ].filter(Boolean).join(', ') }
})
</script>

<template>
  <section class="file-why" :class="{ 'file-why--large': large, 'file-why--collapsed': collapsed }">
    <header class="file-why-header">
      <button class="file-why-toggle" type="button" :aria-expanded="!collapsed" @click="toggle">
        <span class="file-why-arrow" aria-hidden="true">{{ collapsed ? '▸' : '▾' }}</span>
        <h2 class="file-why-title">{{ whyTitle(file) }}</h2>
      </button>
      <button class="file-why-ask" type="button" @click="emit('ask')">Ask about this file</button>
    </header>

    <div v-if="!collapsed" class="file-why-body">
      <FileAsked v-if="file.ask && prompts.length" :ask="file.ask" :prompts="prompts" :source="promptSource" />
      <p v-if="file.why" class="file-why-text">{{ file.why }}</p>
      <p v-else-if="pending.why || busy.why" class="file-why-working">Writing why…</p>
      <div v-else class="file-why-actions">
        <BaseButton @click="emit('explain', 'why')">Explain this file</BaseButton>
        <span v-if="error.why" class="file-why-error">{{ error.why }}</span>
      </div>

      <details v-if="points.length" class="file-why-points" :open="pointsOpen">
        <summary class="file-why-points-title">What to know about it</summary>
        <ul class="file-why-list">
          <li v-for="(p, i) in points" :key="i" class="file-why-point"><NoteText :note="p" @reveal="emit('reveal', $event)" /></li>
        </ul>
      </details>

      <p v-if="coverage" class="file-why-coverage">
        {{ coverage.text }}.
        <template v-if="coverage.explained">
          <span class="file-why-hint--mouse">Point at a change to see why.</span>
          <span class="file-why-hint--touch">Tap a change to see why.</span>
        </template>
      </p>
      <p v-else-if="busy.notes || (pending.notes && file.blockCount > 0)" class="file-why-working">
        {{ isNew ? 'Finding its key behaviors…' : 'Explaining the changes…' }}
      </p>
      <div v-else-if="canExplain" class="file-why-actions">
        <BaseButton @click="emit('explain', 'notes')">{{ isNew ? 'List key behaviors' : 'Explain changes' }}</BaseButton>
        <span v-if="error.notes" class="file-why-error">{{ error.notes }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.file-why {
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--color-border);
  border-left: 4px solid var(--color-select);
  background: var(--color-select-soft);
}
.file-why-header { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding-right: var(--space-4); }
.file-why-toggle {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 36px;
  padding: var(--space-1) var(--space-3);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
}
.file-why-arrow { width: 1em; color: var(--color-text-muted); }
.file-why-title { margin: 0; font-size: var(--text-md); font-weight: 700; }
.file-why-ask {
  min-height: 36px;
  padding: 0;
  border: none;
  background: none;
  font-size: var(--text-sm);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
  white-space: nowrap;
  cursor: pointer;
}
/* The code below stays in view: a long explanation scrolls in here. */
.file-why-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  max-height: 26vh;
  padding: 0 var(--space-4) var(--space-3) calc(var(--space-3) + 1em + var(--space-2));
  overflow-y: auto;
}
.file-why--large .file-why-body { max-height: 42vh; }
.file-why-text { margin: 0; max-width: 78ch; font-size: var(--text-md); line-height: 1.55; white-space: pre-line; }
.file-why--large .file-why-title,
.file-why--large .file-why-text { font-size: var(--text-lg); }
.file-why-points { width: 100%; }
.file-why-points-title { padding: var(--space-1) 0; font-size: var(--text-sm); font-weight: 600; color: var(--color-text-muted); cursor: pointer; }
.file-why-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr));
  gap: var(--space-4);
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}
.file-why-point { min-width: 0; padding-top: var(--space-2); border-top: 2px solid var(--color-select); }
.file-why-coverage { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.file-why-working { margin: 0; color: var(--color-text-muted); animation: pulse 1.2s ease-in-out infinite; }
.file-why-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.file-why-error { font-size: var(--text-sm); color: var(--color-important); }
.file-why-hint--touch { display: none; }
@media (hover: none) {
  .file-why-hint--mouse { display: none; }
  .file-why-hint--touch { display: inline; }
  .file-why-points-title { display: list-item; padding: var(--space-2) 0; }
}
/* Phones scroll the whole page, so nothing scrolls inside here. */
@media (max-width: 760px) {
  .file-why-body,
  .file-why--large .file-why-body { max-height: none; padding-left: var(--space-4); }
}
</style>
