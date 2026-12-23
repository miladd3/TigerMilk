<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useCardFrame } from './useCardFrame'

/**
 * An HTML page an agent wrote, in the chat. The page is sealed off: see server/shared/htmlcard.ts.
 * A small page is shown whole. A big one is zoomed out, in a window that scrolls.
 */
const props = defineProps<{
  title: string
  url: string
  /** Always show all of it at full size, for a page that is there to be read. */
  whole?: boolean
}>()

const card = ref<HTMLElement>()

const frame = ref<HTMLIFrameElement>()
const fullFrame = ref<HTMLIFrameElement>()
const dialog = ref<HTMLDialogElement>()
const full = ref(false)

const { frameStyle } = useCardFrame(frame, { card, whole: props.whole })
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
  <figure ref="card" class="html-card">
    <figcaption class="html-card-bar">
      <span class="html-card-title">{{ title }}</span>
      <button class="html-card-action" type="button" @click="open">Full screen</button>
      <a class="html-card-action" :href="url" target="_blank" rel="noopener">New tab</a>
    </figcaption>
    <iframe
      ref="frame"
      class="html-card-frame"
      :style="frameStyle"
      :src="`${url}#card`"
      :title="title"
      sandbox="allow-scripts allow-forms allow-downloads"
    />
    <dialog ref="dialog" class="html-card-dialog" :aria-label="title" @close="full = false">
      <div class="html-card-bar">
        <span class="html-card-title">{{ title }}</span>
        <a class="html-card-action" :href="url" target="_blank" rel="noopener">New tab</a>
        <button class="html-card-action" type="button" @click="close">Close</button>
      </div>
      <iframe v-if="full" ref="fullFrame" class="html-card-frame html-card-frame--full" :src="url" :title="`${title}, full screen`" sandbox="allow-scripts allow-forms allow-downloads" />
    </dialog>
  </figure>
</template>

<style scoped>
.html-card { margin: 0; border: 1px solid var(--color-border); background: var(--color-surface); min-width: 0; overflow: hidden; }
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
  background: none;
  color: var(--color-text);
  font-size: var(--text-sm);
  text-decoration: none;
  cursor: pointer;
  &:hover { background: var(--color-surface-2); }
}
/* color-scheme: the page inside follows light and dark like the app around it. */
.html-card-frame { display: block; width: 100%; border: none; transform-origin: 0 0; color-scheme: light dark; }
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
