<script setup lang="ts">
import { ref } from 'vue'

/** The box you type a message to an agent in. Buttons or a hint go in the slot. `attach`: takes images too. */
const props = defineProps<{ label: string; placeholder: string; busy?: boolean; error?: string | null; sendLabel?: string; rows?: number; attach?: boolean }>()
const emit = defineEmits<{ send: [text: string, done: () => void, images: string[]] }>()
const text = ref('')
/** Data URLs. */
const images = ref<string[]>([])

function addImages(files?: FileList | null) {
  for (const f of files ?? []) {
    if (!f.type.startsWith('image/')) continue
    const reader = new FileReader()
    reader.onload = () => images.value.push(reader.result as string)
    reader.readAsDataURL(f)
  }
}
function onPaste(e: ClipboardEvent) {
  if (props.attach) addImages(e.clipboardData?.files)
}
function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  addImages(input.files)
  input.value = '' // so the same file can be picked again
}

function send() {
  const t = text.value.trim()
  if (!t || props.busy) return
  emit('send', t, () => { text.value = ''; images.value = [] }, images.value)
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
      <label v-if="attach" class="message-box-attach">
        Image
        <input class="message-box-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple aria-label="Attach images" @change="onPick">
      </label>
      <slot />
      <button class="message-box-send" type="submit" :disabled="busy || !text.trim()">{{ sendLabel ?? 'Send' }}</button>
    </div>
    <p v-if="error" class="message-box-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.message-box { border: 2px solid var(--color-text); background: var(--color-surface); &:focus-within { border-color: var(--color-select); } }
.message-box-input {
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
.message-box-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); padding: var(--space-2); }
.message-box-images { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-3) 0; list-style: none; }
.message-box-image { display: block; padding: 0; border: 1px solid var(--color-border); background: none; cursor: pointer; &:hover { border-color: var(--color-important); } }
.message-box-thumb { display: block; width: 56px; height: 56px; object-fit: cover; }
.message-box-attach { position: relative; display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--space-3); border: 1px solid var(--color-border); font-size: var(--text-sm); cursor: pointer; &:hover { border-color: var(--color-text); } &:focus-within { outline: 2px solid var(--color-focus); } }
.message-box-file { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; &::file-selector-button { cursor: pointer; } }
.message-box-send {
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
.message-box-error { margin: 0; padding: 0 var(--space-3) var(--space-2); color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
