<script setup lang="ts">
import { ref } from 'vue'
import { getJson } from '@/shared/http'
import { clock } from '@/shared/format'
import type { SentPrompt } from '@shared/types'

/** The exact text a run sent to its agent, loaded when it is opened. */
const props = defineProps<{ runId: number }>()
const sent = ref<SentPrompt[] | null>(null)
const error = ref<string | null>(null)

async function load(e: Event) {
  if (!(e.target as HTMLDetailsElement).open) return
  try {
    sent.value = await getJson<SentPrompt[]>(`/runs/${props.runId}/prompts`)
    error.value = null
  } catch (err) {
    error.value = (err as Error).message
  }
}
</script>

<template>
  <details class="sent-prompts" @toggle="load">
    <summary class="sent-prompts-summary">What the agent was sent</summary>
    <p v-if="error" class="sent-prompts-note" role="alert">Could not load it: {{ error }}</p>
    <p v-else-if="!sent" class="sent-prompts-note">Loading…</p>
    <p v-else-if="!sent.length" class="sent-prompts-note">Nothing was sent.</p>
    <section v-for="s in sent ?? []" :key="s.id" class="sent-prompts-item">
      <p class="sent-prompts-note">{{ clock(Date.parse(s.at)) }} · {{ s.agent }} · {{ s.model }}{{ s.resumed ? ' · resumed' : '' }}</p>
      <template v-if="s.system">
        <h4 class="sent-prompts-title">Role</h4>
        <pre class="sent-prompts-text">{{ s.system }}</pre>
      </template>
      <h4 class="sent-prompts-title">Message</h4>
      <pre class="sent-prompts-text">{{ s.prompt }}</pre>
      <template v-if="s.answer">
        <h4 class="sent-prompts-title">Answer format</h4>
        <pre class="sent-prompts-text">{{ s.answer }}</pre>
      </template>
    </section>
  </details>
</template>

<style scoped>
.sent-prompts { border: 1px solid var(--color-border); min-width: 0; }
.sent-prompts-summary {
  display: flex;
  align-items: center;
  min-height: 36px;
  padding: 0 var(--space-3);
  font-size: var(--text-sm);
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}
.sent-prompts-item { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); border-top: 1px solid var(--color-border); }
.sent-prompts-note { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.sent-prompts > .sent-prompts-note { padding: 0 var(--space-3) var(--space-3); }
.sent-prompts-title { margin: 0; font-size: var(--text-sm); }
.sent-prompts-text {
  margin: 0;
  max-height: 320px;
  overflow: auto;
  padding: var(--space-2) var(--space-3);
  background: var(--color-surface-2);
  font-size: var(--text-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
