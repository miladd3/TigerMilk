<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TaskState } from '@shared/types'

/** Type on the task. What the message does depends on the state; the hint under the box says it. */
const props = defineProps<{ state: TaskState; busy?: boolean; error?: string | null }>()
const emit = defineEmits<{ send: [text: string, done: () => void] }>()

const HINT: Partial<Record<TaskState, { placeholder: string; effect: string }>> = {
  speccing: { placeholder: 'Steer the spec: "keep the old endpoint", "also cover refunds"…', effect: 'The agent stops, reads this, and goes on with the spec.' },
  implementing: { placeholder: 'Steer the build: "use the existing retry helper"…', effect: 'The agent stops, reads this, and goes on where it was.' },
  verifying: { placeholder: 'Ask for a change…', effect: 'Stops the checks and sends the code back to the agent.' },
  blocked: { placeholder: 'Answer the agent…', effect: 'The agent goes on with your answer.' },
  awaiting_review: { placeholder: 'Ask for a change to the code…', effect: 'Sends the code back to the agent, with your open review notes.' },
  ready_to_merge: { placeholder: 'Ask for one more change…', effect: 'Sends the code back to the agent; you approve it again after.' },
  failed: { placeholder: 'Tell the agent what to do differently…', effect: 'Starts the failed stage again with this message.' },
}
const hint = computed(() => HINT[props.state])
const text = ref('')

function send() {
  const t = text.value.trim()
  if (!t || props.busy) return
  emit('send', t, () => { text.value = '' })
}
function onKey(e: KeyboardEvent) {
  // Enter sends, Shift+Enter is a new line; on a phone the button sends.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) {
    e.preventDefault()
    send()
  }
}
</script>

<template>
  <form v-if="hint" class="task-composer" @submit.prevent="send">
    <div class="task-composer-row">
      <textarea
        v-model="text"
        class="task-composer-input"
        rows="2"
        :placeholder="hint.placeholder"
        aria-label="Message the agent"
        :disabled="busy"
        @keydown="onKey"
      />
      <button class="task-composer-send" type="submit" :disabled="busy || !text.trim()">Send</button>
    </div>
    <p class="task-composer-effect">{{ hint.effect }}</p>
    <p v-if="error" class="task-composer-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.task-composer {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border: 1px solid var(--color-text);
  background: var(--color-surface);
}
.task-composer-row { display: flex; gap: var(--space-2); align-items: stretch; }
.task-composer-input {
  flex: 1;
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: 0;
  background: var(--color-bg);
  resize: vertical;
  font: inherit;
  &:focus { border-color: var(--color-select); }
}
.task-composer-send {
  flex: none;
  min-width: 72px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-select);
  background: var(--color-select);
  color: var(--color-select-text);
  font-weight: 700;
  cursor: pointer;
  &:disabled { opacity: 0.5; cursor: default; }
}
.task-composer-effect { margin: 0; font-size: var(--text-xs); color: var(--color-text-muted); }
.task-composer-error { margin: 0; font-size: var(--text-sm); color: var(--color-important); }
</style>
