<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useCardFrame } from './useCardFrame'

/** An HTML page an agent wrote, in the chat. The page is sealed off: see server/shared/htmlcard.ts. */
defineProps<{ title: string; url: string }>()

const frame = ref<HTMLIFrameElement>()
const fullFrame = ref<HTMLIFrameElement>()
const dialog = ref<HTMLDialogElement>()
const full = ref(false)

const { height } = useCardFrame(frame)
useCardFrame(fullFrame, { onEscape: close })

function open() {
  full.value = true
  dialog.value?.showModal()
}
function close() {
  dialog.value?.close()
}
// The page behind the dialog must not scroll along.
const lock = () => { document.documentElement.style.overflow = dialog.value?.open ? 'hidden' : '' }
let observer: MutationObserver | undefined
onMounted(() => {
  observer = new MutationObserver(lock)
  observer.observe(dialog.value!, { attributes: true, attributeFilter: ['open'] })
})
onBeforeUnmount(() => {
  observer?.disconnect()
  document.documentElement.style.overflow = ''
})
</script>

<template>
  <figure class="html-card">
    <figcaption class="html-card-bar">
      <span class="html-card-title">{{ title }}</span>
      <button class="html-card-action" type="button" @click="open">Full screen</button>
      <a class="html-card-action" :href="url" target="_blank" rel="noopener">New tab</a>
    </figcaption>
    <iframe
      ref="frame"
      class="html-card-frame"
      :style="{ '--html-card-height': `${height}px` }"
      :src="`${url}#card`"
      :title="title"
      sandbox="allow-scripts allow-forms"
    />
    <dialog ref="dialog" class="html-card-dialog" :aria-label="title" @close="full = false">
      <div class="html-card-bar">
        <span class="html-card-title">{{ title }}</span>
        <a class="html-card-action" :href="url" target="_blank" rel="noopener">New tab</a>
        <button class="html-card-action" type="button" @click="close">Close</button>
      </div>
      <iframe v-if="full" ref="fullFrame" class="html-card-frame html-card-frame--full" :src="url" :title="`${title}, full screen`" sandbox="allow-scripts allow-forms" />
    </dialog>
  </figure>
</template>

<style scoped>
/* Not clipped, and the frame ends above the round corners: a frame with clipped corners can miss clicks on a phone. */
.html-card { margin: 0; padding-bottom: var(--radius-box); border: 1px solid var(--color-border); border-radius: var(--radius-box); background: var(--color-surface); min-width: 0; }
.html-card-bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3);
}
.html-card-title { flex: 1; min-width: 0; font-size: var(--text-sm); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.html-card-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 30px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-control);
  background: none;
  color: var(--color-text);
  font-size: var(--text-sm);
  text-decoration: none;
  cursor: pointer;
  &:hover { background: var(--color-surface-2); }
}
/* color-scheme: the page inside follows light and dark like the app around it. */
.html-card-frame { display: block; width: 100%; height: var(--html-card-height); border: none; color-scheme: light dark; }
.html-card-frame--full { flex: 1; height: auto; min-height: 0; }
.html-card-dialog {
  width: 100vw;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: none;
  background: var(--color-bg);
  color: var(--color-text);
  &[open] { display: flex; flex-direction: column; }
}
@media (max-width: 760px), (pointer: coarse) {
  .html-card-action { min-height: 36px; }
}
</style>
