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
    <BaseButton variant="primary" class="task-draft-button" @click="emit('open')">Edit and start</BaseButton>
  </section>
</template>

<style scoped>
.task-draft { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); padding: var(--space-4); border-radius: var(--radius-box); background: var(--color-surface-2); }
.task-draft-title { overflow-wrap: anywhere; }
.task-draft-body { max-width: 100%; max-height: 240px; margin: 0; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--text-md); line-height: 1.55; }
.task-draft-button { min-height: 36px; margin-top: var(--space-1); border-radius: var(--radius-control); }
</style>
