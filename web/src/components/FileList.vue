<script setup lang="ts">
import { ref } from 'vue'
import FileListItem from './FileListItem.vue'
import type { ChangedFile } from '@shared/types'

defineProps<{
  important: ChangedFile[]
  boring: ChangedFile[]
  boringSummary?: string
  /** The AI is still deciding which files are important. */
  checking?: boolean
  activePath?: string
}>()
const emit = defineEmits<{ select: [path: string] }>()
const boringOpen = ref(false)
</script>

<template>
  <nav class="file-list">
    <section class="file-list-section">
      <h3 class="file-list-heading file-list-heading--important">Important <span class="file-list-count">{{ important.length }}</span></h3>
      <div v-if="checking" class="file-list-checking" role="status">
        <span class="file-list-spinner" aria-hidden="true" />
        <span>
          <strong>Finding the important files…</strong>
          Boring files may still move up here.
        </span>
      </div>
      <p v-if="important.length === 0 && !checking" class="file-list-empty">Nothing important in this change.</p>
      <FileListItem
        v-for="f in important"
        :key="f.path"
        :file="f"
        :active="f.path === activePath"
        @select="emit('select', f.path)"
      />
    </section>

    <section class="file-list-section">
      <h3 class="file-list-heading file-list-heading--toggle">
        <button class="file-list-toggle" type="button" :aria-expanded="boringOpen" @click="boringOpen = !boringOpen">
          <span>Boring <span class="file-list-count">{{ boring.length }}</span></span>
          <span class="file-list-chevron" aria-hidden="true">{{ boringOpen ? '▾' : '▸' }}</span>
        </button>
      </h3>
      <p v-if="boringSummary" class="file-list-summary">{{ boringSummary }}</p>
      <template v-if="boringOpen">
        <FileListItem
          v-for="f in boring"
          :key="f.path"
          :file="f"
          :active="f.path === activePath"
          @select="emit('select', f.path)"
        />
      </template>
    </section>
  </nav>
</template>

<style scoped>
.file-list { display: flex; flex-direction: column; gap: var(--space-4); }
.file-list-section { display: flex; flex-direction: column; gap: 2px; }
.file-list-heading {
  margin: 0;
  padding: 0 var(--space-3);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--color-text);

}
.file-list-count { font-weight: 400; margin-left: 4px; color: var(--color-text-muted); }
.file-list-heading--important { color: var(--color-important); }
.file-list-heading--toggle { padding: 0; }
.file-list-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0 var(--space-3);
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
@media (max-width: 760px), (pointer: coarse) {
  .file-list-toggle { min-height: 36px; }
}
.file-list-chevron { color: var(--color-text-muted); font-size: var(--text-xs); }
.file-list-checking {
  display: flex;
  gap: var(--space-2);
  align-items: flex-start;
  margin: var(--space-1) var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-left: 3px solid var(--color-select);
  background: var(--color-select-soft);
  font-size: var(--text-sm);
  color: var(--color-text);

  & strong { display: block; font-weight: 700; }
}
.file-list-spinner {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  border: 2px solid var(--color-select);
  border-right-color: transparent;
  border-radius: 50%;
  animation: file-list-spin 0.8s linear infinite;
}
@keyframes file-list-spin { to { transform: rotate(360deg); } }
.file-list-summary, .file-list-empty {
  margin: 2px 0 4px;
  padding: 0 var(--space-3);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
</style>
