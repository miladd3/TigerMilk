<script setup lang="ts">
// What the human asked the coding agent, on the task or in its session logs: the request the diff is
// checked against. Prompts that changed files come first; the others (questions, retries) fold away.
import { computed, ref } from 'vue'
import { agentsOf, MANUAL_TEXT, needsLook, promptTime, shortPrompt } from '@/lib/agents'
import type { Review } from '@shared/types'

const props = defineProps<{ review: Review }>()
const emit = defineEmits<{ select: [path: string] }>()

const open = ref(false)
const showAll = ref(false)
const changed = computed(() => props.review.prompts.filter((p) => p.files > 0))
const others = computed(() => props.review.prompts.length - changed.value.length)
const shown = computed(() => (showAll.value ? props.review.prompts : changed.value))
/** Files that do something nobody asked for, or that no agent wrote. */
const flagged = computed(() => props.review.files.filter(needsLook))
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
</script>

<template>
  <section class="agent-prompts" :class="{ 'agent-prompts--open': open }">
    <button class="agent-prompts-bar" type="button" :aria-expanded="open" @click="open = !open">
      <span class="agent-prompts-arrow" aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
      <span class="agent-prompts-label">
        What you asked {{ agentsOf(review.prompts) }}:
        <strong>{{ plural(changed.length, 'prompt') }}</strong> wrote this change
      </span>
      <span v-if="flagged.length" class="agent-prompts-flag">{{ plural(flagged.length, 'file') }} not asked for</span>
      <span v-else-if="review.scopeStatus === 'pending'" class="agent-prompts-checking">Checking against your prompts…</span>
      <span v-else-if="review.scopeStatus === 'done'" class="agent-prompts-ok">Every file matches a prompt</span>
    </button>

    <div v-if="open" class="agent-prompts-body">
      <ol class="agent-prompts-list">
        <li v-for="p in shown" :key="p.id" class="agent-prompts-item" :class="{ 'agent-prompts-item--idle': !p.files }">
          <span class="agent-prompts-id">{{ p.id }}</span>
          <span class="agent-prompts-text" :title="p.text">{{ shortPrompt(p, 160) }}</span>
          <span class="agent-prompts-meta">
            {{ p.files ? plural(p.files, 'file') : 'no changes' }}<template v-if="promptTime(p)"> · {{ promptTime(p) }}</template>
          </span>
        </li>
      </ol>
      <button v-if="others" class="agent-prompts-more" type="button" @click="showAll = !showAll">
        {{ showAll ? 'Only prompts that changed files' : `Show ${plural(others, 'other prompt')}` }}
      </button>
      <div v-if="flagged.length" class="agent-prompts-flagged">
        <p class="agent-prompts-flagged-title">Look at these first:</p>
        <ul class="agent-prompts-flagged-list">
          <li v-for="f in flagged" :key="f.path">
            <button class="agent-prompts-file" type="button" @click="emit('select', f.path)">{{ f.path }}</button>
            <span class="agent-prompts-reason">{{ f.ask?.scope && !f.ask.scope.asked ? f.ask.scope.reason : MANUAL_TEXT[review.promptSource] }}</span>
          </li>
        </ul>
      </div>
      <p class="agent-prompts-note">{{ review.promptSource === 'task'
        ? 'From this task: its text, and what you asked for since.'
        : `From the ${agentsOf(review.prompts)} session logs on the computer Factory runs on. Only the agent of this review gets them.` }}</p>
    </div>
  </section>
</template>

<style scoped>
.agent-prompts { border-bottom: 1px solid var(--color-border); background: var(--color-surface); }
.agent-prompts-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-3);
  width: 100%;
  min-height: 36px;
  padding: var(--space-1) var(--space-4);
  border: none;
  background: none;
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
}
.agent-prompts-arrow { width: 1em; color: var(--color-text-muted); }
.agent-prompts-label { color: var(--color-text-muted); }
.agent-prompts-label strong { color: var(--color-text); }
.agent-prompts-flag {
  padding: 1px var(--space-2);
  background: var(--color-warn-soft);
  color: var(--color-warn);
  font-weight: 700;
}
.agent-prompts-checking { color: var(--color-text-muted); animation: pulse 1.4s ease-in-out infinite; }
.agent-prompts-ok { color: var(--color-ok); }
.agent-prompts-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  max-height: 40vh;
  padding: 0 var(--space-4) var(--space-3) calc(var(--space-4) + 1em + var(--space-3));
  overflow-y: auto;
}
.agent-prompts-list { display: flex; flex-direction: column; gap: var(--space-1); width: 100%; margin: 0; padding: 0; list-style: none; }
.agent-prompts-item { display: grid; grid-template-columns: 2.5em minmax(0, 1fr) auto; gap: var(--space-3); align-items: baseline; }
.agent-prompts-item--idle { color: var(--color-text-muted); }
.agent-prompts-id { font-family: var(--font-code); font-size: var(--text-xs); font-weight: 700; color: var(--color-select); }
.agent-prompts-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-prompts-meta { font-size: var(--text-xs); color: var(--color-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.agent-prompts-more,
.agent-prompts-file {
  padding: 0;
  border: none;
  background: none;
  font-size: var(--text-sm);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.agent-prompts-file { font-family: var(--font-code); font-size: var(--text-xs); }
.agent-prompts-flagged { width: 100%; padding: var(--space-2) var(--space-3); border-left: 3px solid var(--color-warn); background: var(--color-warn-soft); }
.agent-prompts-flagged-title { margin: 0 0 var(--space-1); font-size: var(--text-sm); font-weight: 700; }
.agent-prompts-flagged-list { display: flex; flex-direction: column; gap: var(--space-1); margin: 0; padding: 0; list-style: none; font-size: var(--text-sm); }
.agent-prompts-reason { margin-left: var(--space-2); }
.agent-prompts-note { margin: 0; font-size: var(--text-xs); color: var(--color-text-muted); }
@media (max-width: 760px), (pointer: coarse) {
  .agent-prompts-more,
  .agent-prompts-file { min-height: 36px; }
}
@media (max-width: 760px) {
  .agent-prompts-bar { padding: var(--space-1) var(--space-3); }
  .agent-prompts-body { padding-left: var(--space-3); }
  .agent-prompts-item { grid-template-columns: 2.5em minmax(0, 1fr); }
  .agent-prompts-meta { grid-column: 2; }
}
</style>
