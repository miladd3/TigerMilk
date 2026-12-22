<script setup lang="ts">
import { ref } from 'vue'

/** The box you type in: big on the start page, at the bottom of a discussion. Buttons go in the slot. */
const props = defineProps<{ label: string; placeholder: string; busy?: boolean; error?: string | null; sendLabel?: string; rows?: number }>()
const emit = defineEmits<{ send: [text: string, done: () => void] }>()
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
  <form class="discussion-composer" @submit.prevent="send">
    <textarea
      v-model="text"
      class="discussion-composer-input"
      :rows="rows ?? 2"
      :placeholder="placeholder"
      :aria-label="label"
      @keydown="onKey"
    />
    <div class="discussion-composer-bar">
      <slot />
      <button class="discussion-composer-send" type="submit" :disabled="busy || !text.trim()">{{ sendLabel ?? 'Send' }}</button>
    </div>
    <p v-if="error" class="discussion-composer-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.discussion-composer { border: 2px solid var(--color-text); background: var(--color-surface); &:focus-within { border-color: var(--color-select); } }
.discussion-composer-input {
  display: block;
  width: 100%;
  max-height: 40dvh;
  padding: var(--space-3) var(--space-3) 0;
  border: none;
  background: transparent;
  font-size: 16px;
  resize: none;
  field-sizing: content;
  &:focus { outline: none; }
}
.discussion-composer-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2); }
.discussion-composer-send {
  min-height: 36px;
  margin-left: auto;
  padding: 0 var(--space-4);
  border: 1px solid var(--color-select);
  background: var(--color-select);
  color: var(--color-select-text);
  font-weight: 700;
  cursor: pointer;
  &:disabled { opacity: 0.45; cursor: default; }
}
.discussion-composer-error { margin: 0; padding: 0 var(--space-3) var(--space-2); color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
