<script setup lang="ts">
import BaseButton from '@/shared/BaseButton.vue'
import type { HandoffDraft } from '@shared/types'

/** A task the agent wrote in the chat. Nothing starts until you edit it and press Start task. */
defineProps<{ task: HandoffDraft }>()
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <section class="task-draft" aria-label="Task draft">
    <strong class="task-draft-title">{{ task.title }}</strong>
    <p class="task-draft-body">{{ task.body }}</p>
    <BaseButton class="task-draft-button" @click="emit('open')">Edit and start</BaseButton>
  </section>
</template>

<style scoped>
.task-draft { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); padding: var(--space-3) var(--space-4); border: 1px solid var(--color-text); background: var(--color-surface); }
.task-draft-title { font-family: var(--font-name); overflow-wrap: anywhere; }
.task-draft-body { max-width: 100%; max-height: 240px; margin: 0; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--text-sm); }
.task-draft-button { min-height: 36px; }
</style>
