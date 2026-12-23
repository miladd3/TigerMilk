<script setup lang="ts">
import { computed, ref } from 'vue'

/** The box you type a message to an agent in. Choices or a hint go in the slot. `attach`: takes images too. `stoppable`: an empty box offers Stop.
 *  `noImages`: images can't be sent right now; why. More buttons go in the `actions` slot, the send button's face in `send`. */
const props = defineProps<{ label: string; placeholder: string; busy?: boolean; error?: string | null; sendLabel?: string; rows?: number; attach?: boolean; stoppable?: boolean; noImages?: string }>()
const emit = defineEmits<{ send: [text: string, done: () => void, images: string[]]; stop: [] }>()
const text = ref('')
/** Data URLs. */
const images = ref<string[]>([])

/** Attached images that can't go along: kept, but nothing is sent. */
const blocked = computed(() => !!props.noImages && images.value.length > 0)
const disabled = computed(() => props.busy || !text.value.trim() || blocked.value)
const done = () => { text.value = ''; images.value = [] }

function addImages(files?: FileList | null) {
  for (const f of files ?? []) {
    if (!f.type.startsWith('image/')) continue
    const reader = new FileReader()
    reader.onload = () => images.value.push(reader.result as string)
    reader.readAsDataURL(f)
  }
}
function onPaste(e: ClipboardEvent) {
  if (props.attach && !props.noImages) addImages(e.clipboardData?.files)
}
function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  addImages(input.files)
  input.value = '' // so the same file can be picked again
}

function send() {
  if (disabled.value) return
  emit('send', text.value.trim(), done, images.value)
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
  <form class="message-box" @submit.prevent="send">
    <textarea
      v-model="text"
      class="message-box-input"
      :rows="rows ?? 2"
      :placeholder="placeholder"
      :aria-label="label"
      @keydown="onKey"
      @paste="onPaste"
    />
    <ul v-if="images.length" class="message-box-images" aria-label="Attached images">
      <li v-for="(src, i) in images" :key="i">
        <button class="message-box-image" type="button" :aria-label="`Remove image ${i + 1}`" title="Remove" @click="images.splice(i, 1)"><img class="message-box-thumb" :src="src" alt=""></button>
      </li>
    </ul>
    <div class="message-box-bar">
      <label v-if="attach && !noImages" class="message-box-attach" title="Attach images">
        <svg class="message-box-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m16 9.5-6 6a3.9 3.9 0 0 1-5.5-5.500l6.5-6.500a2.6 2.6 0 0 1 3.7 3.700l-6.4 6.400a1.3 1.3 0 0 1-1.9-1.900l5.6-5.5" /></svg>
        <input class="message-box-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple aria-label="Attach images" @change="onPick">
      </label>
      <slot />
      <slot name="actions" :text="text.trim()" :done="done" :disabled="disabled" />
      <button v-if="stoppable && !text.trim()" class="message-box-send" type="button" aria-label="Stop" title="Stop" :disabled="busy" @click="emit('stop')">
        <svg class="message-box-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="6" y="6" width="8" height="8" rx="1.5" fill="currentColor" /></svg>
      </button>
      <button v-else class="message-box-send" type="submit" :aria-label="sendLabel ?? 'Send'" :title="sendLabel ?? 'Send'" :disabled="disabled">
        <slot name="send"><svg class="message-box-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 15.500v-11m-4.5 4.5 4.5-4.5 4.5 4.5" /></svg></slot>
      </button>
    </div>
    <p v-if="blocked" class="message-box-note" role="status">{{ noImages }}</p>
    <p v-if="error" class="message-box-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.message-box { border: 1px solid var(--color-border); background: var(--color-surface); &:focus-within { border-color: var(--color-text-muted); } }
.message-box-input {
  display: block;
  width: 100%;
  max-height: 40dvh;
  padding: 14px var(--space-4) var(--space-1);
  border: none;
  background: transparent;
  font-size: 16px;
  line-height: 1.5;
  resize: none;
  field-sizing: content;
  &:focus { outline: none; }
  &::placeholder { color: var(--color-text-muted); }
}
.message-box-bar { display: flex; align-items: center; gap: 2px; padding: var(--space-1) var(--space-2) var(--space-2); }
.message-box-images { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-4); list-style: none; }
.message-box-image { display: block; padding: 0; border: none; background: none; overflow: hidden; cursor: pointer; &:hover { opacity: 0.6; } }
.message-box-thumb { display: block; width: 56px; height: 56px; object-fit: cover; }
.message-box-icon { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.message-box-attach { position: relative; flex: none; display: grid; place-items: center; width: 36px; height: 36px; color: var(--color-text-muted); &:hover { background: var(--color-surface-2); color: var(--color-text); } &:focus-within { outline: 2px solid var(--color-focus); } }
.message-box-file { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; &::file-selector-button { cursor: pointer; } }
.message-box-send {
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  margin-left: auto;
  padding: 0;
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-text);
  cursor: pointer;
  &:disabled { background: var(--color-surface-2); color: var(--color-text-muted); cursor: default; }
}
.message-box-note { margin: 0; padding: 0 var(--space-4) var(--space-3); color: var(--color-text-muted); font-size: var(--text-sm); }
.message-box-error { margin: 0; padding: 0 var(--space-4) var(--space-3); color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
