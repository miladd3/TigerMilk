<script setup lang="ts">
import { onMounted, ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import TextField from '@/shared/TextField.vue'
import type { HandoffDraft } from '@shared/types'

/** Turn a discussion into a pull request or a task: the agent drafts it, you edit it. */
const props = defineProps<{ kind: 'pr' | 'task'; fallbackTitle: string; draft: () => Promise<HandoffDraft>; busy?: boolean; error?: string | null }>()
const emit = defineEmits<{ submit: [draft: HandoffDraft]; cancel: [] }>()

const TEXT = {
  pr: { heading: 'Open a pull request', effect: 'It opens on GitHub now. Factory runs the checks, and you review the code before you merge.', submit: 'Open PR' },
  task: { heading: 'Make a task', effect: 'It starts in the pipeline with a spec for you to approve. Code changed in this discussion is not carried over.', submit: 'Start task' },
}
const title = ref('')
const body = ref('')
const drafting = ref(true)
const draftError = ref<string | null>(null)

onMounted(async () => {
  try {
    const d = await props.draft()
    // Don't overwrite what was typed while the agent was writing.
    title.value ||= d.title
    body.value ||= d.body
  } catch (e) {
    draftError.value = (e as Error).message
    title.value ||= props.fallbackTitle
  } finally {
    drafting.value = false
  }
})
</script>

<template>
  <form class="handoff-form" :aria-label="TEXT[kind].heading" @submit.prevent="emit('submit', { title, body })">
    <h2 class="handoff-form-heading">{{ TEXT[kind].heading }}</h2>
    <TextField v-model="title" label="Title" :placeholder="drafting ? 'The agent is writing a draft…' : ''" />
    <label class="handoff-form-field">
      <span class="handoff-form-label">Description</span>
      <textarea v-model="body" class="handoff-form-body" rows="7" :placeholder="drafting ? 'You can start typing; it won\'t be replaced.' : ''" />
    </label>
    <p v-if="draftError" class="handoff-form-error" role="alert">No draft: {{ draftError }}</p>
    <p class="handoff-form-effect">{{ TEXT[kind].effect }}</p>
    <div class="handoff-form-actions">
      <BaseButton type="submit" variant="primary" class="handoff-form-button" :disabled="busy || !title.trim()">{{ TEXT[kind].submit }}</BaseButton>
      <BaseButton class="handoff-form-button" :disabled="busy" @click="emit('cancel')">Cancel</BaseButton>
    </div>
    <p v-if="error" class="handoff-form-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.handoff-form { display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-4); border-radius: var(--radius-box); background: var(--color-surface-2); }
.handoff-form :deep(.text-field-input) { border-radius: var(--radius-control); font-family: inherit; }
.handoff-form-heading { margin: 0; font-size: 16px; }
.handoff-form-field { display: flex; flex-direction: column; gap: 4px; }
.handoff-form-label { font-size: var(--text-sm); font-weight: 500; }
.handoff-form-body { padding: 8px 12px; border: 1px solid var(--color-border); border-radius: var(--radius-control); background: var(--color-bg); font-size: 16px; line-height: 1.45; resize: vertical; &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); } }
.handoff-form-effect { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.handoff-form-actions { display: flex; gap: var(--space-2); }
.handoff-form-button { min-height: 36px; border-radius: var(--radius-control); padding: 0 var(--space-4); }
.handoff-form-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
