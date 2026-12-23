<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import type { Question } from '@shared/types'

/** The agent asks you to choose. One question with one answer is a single click; the message box works too. */
const props = defineProps<{ questions: Question[]; answered: boolean }>()
const emit = defineEmits<{ answer: [text: string] }>()

const single = computed(() => props.questions.length === 1 && !props.questions[0].multiSelect)
const picked = ref<string[][]>(props.questions.map(() => []))
function pick(i: number, label: string) {
  if (single.value) return emit('answer', label)
  const now = picked.value[i]
  if (props.questions[i].multiSelect) picked.value[i] = now.includes(label) ? now.filter((l) => l !== label) : [...now, label]
  else picked.value[i] = [label]
}
const send = () => emit('answer', props.questions.map((q, i) => `${q.header}: ${picked.value[i].join(', ')}`).join('\n'))
</script>

<template>
  <section class="ask-card" aria-label="Question">
    <div v-for="(q, i) in questions" :key="i" class="ask-card-question" role="group" :aria-label="q.question">
      <strong class="ask-card-title">{{ q.question }}</strong>
      <button
        v-for="o in q.options"
        :key="o.label"
        class="ask-card-option"
        :class="{ 'ask-card-option--on': picked[i].includes(o.label) }"
        type="button"
        :disabled="answered"
        :aria-pressed="single ? undefined : picked[i].includes(o.label)"
        @click="pick(i, o.label)"
      >
        <span class="ask-card-label">{{ o.label }}</span>
        <span v-if="o.description" class="ask-card-description">{{ o.description }}</span>
      </button>
    </div>
    <BaseButton v-if="!single && !answered" variant="primary" class="ask-card-send" :disabled="picked.some((p) => !p.length)" @click="send">Answer</BaseButton>
  </section>
</template>

<style scoped>
.ask-card { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-4); padding: var(--space-4); background: var(--color-surface-2); }
.ask-card-question { display: flex; flex-direction: column; gap: var(--space-1); width: 100%; min-width: 0; }
.ask-card-title { margin-bottom: var(--space-1); overflow-wrap: anywhere; }
.ask-card-option {
  display: flex;
  flex-direction: column;
  min-height: 36px;
  padding: var(--space-2) var(--space-3);
  border: none;
  background: var(--color-surface);
  color: var(--color-text);
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
  &:hover:not(:disabled) { background: var(--color-select-soft); }
  &:disabled { opacity: 0.6; cursor: default; }
}
.ask-card-option--on { background: var(--color-select-soft); box-shadow: inset 3px 0 0 var(--color-select); }
.ask-card-label { font-weight: 600; }
.ask-card-description { font-size: var(--text-sm); color: var(--color-text-muted); }
.ask-card-send { min-height: 36px; }
</style>
