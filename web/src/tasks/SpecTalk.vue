<script setup lang="ts">
import { computed, ref } from 'vue'
import DiscussionThread from '@/discussions/DiscussionThread.vue'
import DiscussionComposer from '@/discussions/DiscussionComposer.vue'
import { useDiscussion } from '@/discussions/useDiscussion'
import { useBusy } from '@/shared/useBusy'
import { postJson } from '@/shared/http'
import { clock } from '@/shared/format'

/**
 * Talk about a spec: ask questions (the discussion's chat, read only), and at the gate, ask for a new draft
 * from the same box.
 */
const props = defineProps<{
  taskId: number
  /** The discussion that holds the questions, once there is one (0 = none). */
  chatId: number
  /** At the spec gate, the box can also change the spec. */
  canChange?: boolean
  changing?: boolean
  changeError?: string | null
}>()
const emit = defineEmits<{ change: [text: string, done: () => void] }>()

type Mode = 'ask' | 'change'
const MODES: { id: Mode; label: string }[] = [{ id: 'ask', label: 'Ask' }, { id: 'change', label: 'Change the spec' }]
const mode = ref<Mode>('ask')
const active = computed<Mode>(() => (props.canChange ? mode.value : 'ask'))

const { discussion, loadError, busy, error, stop, resume } = useDiscussion(() => props.chatId)
const asking = useBusy()
const running = computed(() => discussion.value?.status === 'running')
/** The agent has answered something, so there may be something to put in the spec. */
const settled = computed(() => !running.value && !!discussion.value?.messages.some((m) => m.role === 'agent'))
const problem = computed(() => (active.value === 'change' ? props.changeError : asking.error.value ?? error.value) ?? null)

async function onSend(text: string, done: () => void) {
  if (active.value === 'change') return emit('change', text, done)
  await asking.run(() => postJson(`/tasks/${props.taskId}/spec/ask`, { text }))
  if (!asking.error.value) done()
}
function putInSpec() {
  emit('change', 'Put what we settled in the chat about this draft into the spec.', () => {})
}
</script>

<template>
  <section class="spec-talk" aria-label="Talk about the spec">
    <DiscussionThread v-if="discussion" :discussion="discussion" />
    <p v-else-if="chatId && loadError" class="spec-talk-error" role="alert">Could not load the chat: {{ loadError }}</p>

    <p v-if="discussion?.status === 'waiting_limit' && discussion.limitUntil" class="spec-talk-note" role="status">
      Paused for the plan limit until {{ clock(discussion.limitUntil) }}. It answers by itself after that.
    </p>
    <div v-if="running || discussion?.status === 'interrupted' || (canChange && settled)" class="spec-talk-actions">
      <button v-if="running" class="spec-talk-button" type="button" :disabled="busy" @click="stop">Stop</button>
      <button v-else-if="discussion?.status === 'interrupted'" class="spec-talk-button" type="button" :disabled="busy" @click="resume">Continue</button>
      <button v-if="canChange && settled" class="spec-talk-button" type="button" :disabled="changing" @click="putInSpec">Put this in the spec</button>
    </div>

    <DiscussionComposer
      label="Message about the spec"
      :placeholder="active === 'ask' ? 'Ask about the spec: why this way, what happens if…' : 'Say what to change: show the failure path, keep the old endpoint…'"
      :send-label="active === 'ask' ? 'Ask' : 'New draft'"
      :busy="active === 'ask' ? asking.busy.value : changing"
      :error="problem"
      @send="onSend"
    >
      <div v-if="canChange" class="spec-talk-modes" role="radiogroup" aria-label="What the message does">
        <button
          v-for="m in MODES"
          :key="m.id"
          class="spec-talk-mode"
          :class="{ 'spec-talk-mode--on': mode === m.id }"
          type="button"
          role="radio"
          :aria-checked="mode === m.id"
          @click="mode = m.id"
        >{{ m.label }}</button>
      </div>
    </DiscussionComposer>
    <p v-if="canChange" class="spec-talk-note">
      {{ active === 'ask' ? 'Answers don\'t change the spec.' : 'The agent rewrites the page and the lists together, with your edits. The current draft is kept.' }}
    </p>
  </section>
</template>

<style scoped>
.spec-talk { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.spec-talk-note { margin: 0; color: var(--color-text-muted); font-size: var(--text-xs); }
.spec-talk-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.spec-talk-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.spec-talk-button { min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-text); background: var(--color-surface); color: var(--color-text); font-weight: 600; cursor: pointer; &:hover:not(:disabled) { background: var(--color-select-soft); } &:disabled { opacity: 0.5; cursor: default; } }
.spec-talk-modes { display: flex; }
.spec-talk-mode {
  min-height: 36px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
  & + & { border-left: none; }
}
.spec-talk-mode--on { background: var(--color-text); border-color: var(--color-text); color: var(--color-bg); }
@media (max-width: 760px), (pointer: coarse) {
  .spec-talk-button { min-height: 36px; }
}
</style>
