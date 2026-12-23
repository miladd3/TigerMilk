<script setup lang="ts">
// Shown in the bar of every page while there is a new version of Tigermilk.
import { onMounted, useTemplateRef } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import { useBusy } from '@/shared/useBusy'
import { useUpdate } from './useUpdate'

const COMMAND = 'curl -fsSL https://raw.githubusercontent.com/miladd3/tigermilk/main/install.sh | sh'

const { update, load, start } = useUpdate()
const { busy, error, run } = useBusy()
const dialog = useTemplateRef('dialog')
const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

function open() {
  void load()
  dialog.value?.showModal()
}
onMounted(load)
</script>

<template>
  <div v-if="update?.latest" class="update-button">
    <button class="update-button-open" type="button" @click="open">{{ update.updating ? 'Updating…' : 'Update' }}</button>
    <dialog ref="dialog" class="update-button-dialog" aria-labelledby="update-button-title">
      <h2 id="update-button-title" class="update-button-title">{{ update.updating ? 'Updating Tigermilk' : 'New version of Tigermilk' }}</h2>
      <p v-if="update.updating" class="update-button-text" role="status">
        This takes a minute or two. You can keep working until Tigermilk restarts at the end; then this page reloads by itself.
      </p>
      <template v-else>
        <p v-if="error || update.error" class="update-button-error" role="alert">The last try failed: {{ error || update.error }}</p>
        <ul class="update-button-changes">
          <li v-for="(change, i) in update.latest.changes" :key="i" class="update-button-change">{{ change }}</li>
        </ul>
        <a class="update-button-link" :href="update.latest.url" target="_blank" rel="noopener noreferrer">See the code on GitHub ↗</a>
        <template v-if="update.canUpdate">
          <p v-if="update.tasksRunning" class="update-button-text">
            {{ count(update.tasksRunning, 'task is', 'tasks are') }} running. The restart interrupts that work, and it continues by itself.
          </p>
          <p v-if="update.discussionsRunning" class="update-button-text">
            {{ count(update.discussionsRunning, 'discussion is', 'discussions are') }} being answered. If the restart cuts an answer off, press Continue there.
          </p>
        </template>
        <template v-else>
          <p class="update-button-text">Tigermilk runs in Docker here, so update it on the server with:</p>
          <code class="update-button-command">{{ COMMAND }}</code>
        </template>
      </template>
      <div class="update-button-actions">
        <BaseButton @click="dialog?.close()">{{ update.canUpdate && !update.updating ? 'Later' : 'Close' }}</BaseButton>
        <BaseButton v-if="update.canUpdate && !update.updating" variant="primary" :disabled="busy" @click="run(start)">
          {{ error || update.error ? 'Try again' : 'Update now' }}
        </BaseButton>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.update-button-open {
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-select);
  background: var(--color-select);
  color: var(--color-select-text);
  font-size: var(--text-sm);
  white-space: nowrap;
  cursor: pointer;
}
.update-button-dialog {
  width: min(480px, calc(100vw - 2 * var(--space-4)));
  padding: var(--space-4);
  border: 1px solid var(--color-text);
  background: var(--color-surface);
  color: var(--color-text);
  &[open] { display: flex; flex-direction: column; gap: var(--space-3); }
  &::backdrop { background: var(--color-scrim); }
}
.update-button-title { margin: 0; font-size: var(--text-lg); }
.update-button-text { margin: 0; color: var(--color-text-muted); }
.update-button-error { margin: 0; color: var(--color-important); overflow-wrap: anywhere; }
.update-button-changes { margin: 0; padding-left: var(--space-4); max-height: 40vh; overflow-y: auto; }
.update-button-change { overflow-wrap: anywhere; & + & { margin-top: var(--space-1); } }
.update-button-link { display: flex; align-items: center; min-height: 36px; width: fit-content; color: var(--color-text); font-weight: 600; }
.update-button-command { padding: var(--space-2); background: var(--color-surface-2); font-family: var(--font-code); font-size: var(--text-sm); overflow-wrap: anywhere; }
.update-button-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
@media (max-width: 760px), (pointer: coarse) {
  .update-button-open { min-height: 36px; }
}
</style>
