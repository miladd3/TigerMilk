<script setup lang="ts">
// An explanation: title, why, and the line of code that shows it.
import { computed } from 'vue'
import type { Note } from '@shared/types'

const props = defineProps<{ note: Note }>()
const emit = defineEmits<{ reveal: [line: number] }>()

const paragraphs = computed(() => props.note.text.split(/\n+/).map((p) => p.trim()).filter(Boolean)
  .map((text) => ({ text, example: /^example\b/i.test(text) })))
</script>

<template>
  <div class="note-text">
    <h3 class="note-text-title">
      {{ note.title }}
      <span v-if="note.likely" class="note-text-likely" title="A guess: the AI wasn't sure, or the code it quoted wasn't found">Likely</span>
    </h3>
    <p v-for="(p, i) in paragraphs" :key="i" class="note-text-why" :class="{ 'note-text-why--example': p.example }">{{ p.text }}</p>
    <button
      v-if="note.evidence"
      class="note-text-evidence"
      type="button"
      :title="`Show line ${note.line}`"
      @click="emit('reveal', note.line!)"
    ><code>{{ note.evidence }}</code></button>
  </div>
</template>

<style scoped>
.note-text { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); }
.note-text-title { margin: 0; font-size: var(--text-md); font-weight: 700; line-height: 1.35; }
.note-text-likely {
  margin-left: var(--space-1);
  padding: 1px 6px;
  background: var(--color-warn-soft);
  color: var(--color-warn);
  font-size: var(--text-xs);
  font-weight: 600;
}
.note-text-why { margin: 0; font-size: var(--text-md); line-height: 1.5; }
.note-text-why--example { padding-left: var(--space-2); border-left: 2px solid var(--color-border); color: var(--color-text-muted); }
.note-text-evidence {
  max-width: 100%;
  padding: 3px 6px;
  border: none;
  background: var(--color-surface-2);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  text-align: left;
  cursor: pointer;

  & code { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  &:hover { color: var(--color-text); outline: 1px solid var(--color-select); }
}
@media (hover: none) { .note-text-evidence { min-height: 36px; } }
</style>
