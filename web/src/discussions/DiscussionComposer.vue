<script setup lang="ts">
import { ref } from 'vue'

/** The box you type in: big on the start page, at the bottom of a discussion. Buttons go in the slot. `attach`: takes images too. */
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
  <form class="discussion-composer" @submit.prevent="send">
    <textarea
      v-model="text"
      class="discussion-composer-input"
      :rows="rows ?? 2"
      :placeholder="placeholder"
      :aria-label="label"
      @keydown="onKey"
      @paste="onPaste"
    />
    <ul v-if="images.length" class="discussion-composer-images" aria-label="Attached images">
      <li v-for="(src, i) in images" :key="i">
        <button class="discussion-composer-image" type="button" :aria-label="`Remove image ${i + 1}`" title="Remove" @click="images.splice(i, 1)"><img class="discussion-composer-thumb" :src="src" alt=""></button>
      </li>
    </ul>
    <div class="discussion-composer-bar">
      <label v-if="attach" class="discussion-composer-attach">
        Image
        <input class="discussion-composer-file" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple aria-label="Attach images" @change="onPick">
      </label>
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
.discussion-composer-images { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: 0; padding: var(--space-2) var(--space-3) 0; list-style: none; }
.discussion-composer-image { display: block; padding: 0; border: 1px solid var(--color-border); background: none; cursor: pointer; &:hover { border-color: var(--color-important); } }
.discussion-composer-thumb { display: block; width: 56px; height: 56px; object-fit: cover; }
.discussion-composer-attach { position: relative; display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--space-3); border: 1px solid var(--color-border); font-size: var(--text-sm); cursor: pointer; &:hover { border-color: var(--color-text); } &:focus-within { outline: 2px solid var(--color-focus); } }
.discussion-composer-file { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; &::file-selector-button { cursor: pointer; } }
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
