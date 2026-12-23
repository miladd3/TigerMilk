<script setup lang="ts">
import { computed } from 'vue'
import MessageBox from '@/shared/MessageBox.vue'
import type { TaskState } from '@shared/types'

/** Type on the task. What the message does depends on the state; the hint in the box says it. */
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
</script>

<template>
  <MessageBox
    v-if="hint"
    label="Message the agent"
    :placeholder="hint.placeholder"
    :busy="busy"
    :error="error"
    @send="(text, done) => emit('send', text, done)"
  >
    <p class="task-composer-effect">{{ hint.effect }}</p>
  </MessageBox>
</template>

<style scoped>
.task-composer-effect { flex: 1; min-width: 0; margin: 0; padding-left: var(--space-2); font-size: var(--text-xs); color: var(--color-text-muted); }
</style>
