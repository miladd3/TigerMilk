<script setup lang="ts">
// Which prompt asked for a file's changes, above its why. Warns when it does something nobody asked for, or when
// no agent wrote it.
import { computed } from 'vue'
import { AGENT_NAMES, MANUAL_TEXT, askState, shortPrompt } from '@/lib/agents'
import type { AgentPrompt, FileAsk, Review } from '@shared/types'

const props = defineProps<{ ask: FileAsk; prompts: AgentPrompt[]; source: Review['promptSource'] }>()

const state = computed(() => askState(props.ask))
const asked = computed(() => props.ask.prompts.map((id) => props.prompts.find((p) => p.id === id)).filter((p): p is AgentPrompt => !!p))
const manual = computed(() => Object.values(props.ask.blocks).filter((p) => p === null).length)
const total = computed(() => Object.keys(props.ask.blocks).length)
/** Lines inside the agent's changes that it didn't write. */
const extraLines = computed(() => Object.values(props.ask.extra ?? {}).flat().length)
const partly = computed(() => {
  const n = extraLines.value
  const by = props.source === 'task' ? 'by someone else' : 'by hand, or by a shell command'
  return [
    manual.value ? `${manual.value} of ${total.value} changes didn't come from the agent.` : '',
    n ? `${n} line${n === 1 ? '' : 's'} inside its changes ${n === 1 ? 'was' : 'were'} written ${by}.` : `They were made ${by}.`,
    'Open a marked change to see which.',
  ].filter(Boolean).join(' ')
})
</script>

<template>
  <div class="file-asked" :class="`file-asked--${state}`">
    <p v-if="state === 'unasked'" class="file-asked-flag">
      <strong>Not asked for.</strong> {{ ask.scope!.reason }}
    </p>
    <p v-else-if="state === 'manual'" class="file-asked-flag">
      <strong>The agent didn't write this.</strong> {{ MANUAL_TEXT[source] }}
    </p>
    <ul v-if="asked.length" class="file-asked-list">
      <li v-for="p in asked" :key="p.id" class="file-asked-prompt" :title="p.text">
        <span class="file-asked-id">{{ p.id }}</span>
        <span class="file-asked-from">You asked {{ AGENT_NAMES[p.agent] }}:</span>
        <q class="file-asked-text">{{ shortPrompt(p) }}</q>
      </li>
    </ul>
    <p v-if="state === 'partly'" class="file-asked-partly">{{ partly }}</p>
  </div>
</template>

<style scoped>
.file-asked { display: flex; flex-direction: column; gap: var(--space-1); width: 100%; font-size: var(--text-sm); }
.file-asked-flag {
  margin: 0;
  padding: var(--space-1) var(--space-3);
  border-left: 3px solid var(--color-warn);
  background: var(--color-warn-soft);
}
.file-asked-flag strong { color: var(--color-warn); }
.file-asked-list { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
.file-asked-prompt { display: flex; align-items: baseline; gap: var(--space-2); min-width: 0; }
.file-asked-id { flex: none; font-family: var(--font-code); font-size: var(--text-xs); font-weight: 700; color: var(--color-select); }
.file-asked-from { flex: none; color: var(--color-text-muted); }
.file-asked-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.file-asked-partly { margin: 0; color: var(--color-warn); }
</style>
