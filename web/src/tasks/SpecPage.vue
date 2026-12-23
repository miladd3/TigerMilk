<script setup lang="ts">
import { computed } from 'vue'
import HtmlCard from '@/shared/HtmlCard.vue'
import { renderMarkdown } from '@/shared/markdown'
import type { SpecDraftInfo, SpecPage } from '@shared/types'

/** The page that explains a spec, and the drafts before it. Its goal, checklist and files are SpecEditor's. */
const props = defineProps<{
  page?: SpecPage
  drafts: SpecDraftInfo[]
  title: string
  /** Drafts can be switched and rewritten (only at the spec gate). */
  editable?: boolean
  /** The goal or the checklist was edited after the page was written. */
  stale?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ pick: [n: number]; refresh: [] }>()

const current = computed(() => props.drafts.find((d) => d.n === props.page?.n))
function onPick(e: Event) {
  emit('pick', Number((e.target as HTMLSelectElement).value))
}
</script>

<template>
  <section class="spec-page" aria-label="Spec page">
    <header v-if="editable" class="spec-page-head">
      <h2 class="spec-page-title">Spec</h2>
      <label v-if="page && drafts.length > 1" class="spec-page-drafts">
        <span class="spec-page-drafts-label">Draft</span>
        <select class="spec-page-select" :value="page.n" :disabled="disabled" @change="onPick">
          <option v-for="d in drafts" :key="d.n" :value="d.n">{{ d.n }} of {{ drafts.length }}</option>
        </select>
      </label>
      <p v-if="current?.prompt" class="spec-page-prompt">You asked: “{{ current.prompt }}”</p>
    </header>

    <p v-if="stale" class="spec-page-stale" role="status">
      <span>You edited the goal or the checklist after this page was written. The build follows your edits.</span>
      <button v-if="editable" class="spec-page-refresh" type="button" :disabled="disabled" @click="emit('refresh')">Update the page</button>
    </p>

    <HtmlCard v-if="page?.url" :key="page.url" :title="title" :url="page.url" whole />
    <div v-else-if="page?.text" class="spec-page-text" v-html="renderMarkdown(page.text, { headings: true })" />
    <p v-else class="spec-page-none">The agent wrote no page for this spec. The goal, checklist and files are below.</p>
  </section>
</template>

<style scoped>
.spec-page { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.spec-page-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.spec-page-title { margin: 0; font-size: var(--text-lg); }
.spec-page-drafts { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm); }
.spec-page-drafts-label { font-weight: 700; }
.spec-page-select { min-height: 32px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: 0; background: var(--color-surface); font: inherit; }
.spec-page-prompt { flex-basis: 100%; margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); overflow-wrap: anywhere; }
.spec-page-stale {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-warn);
  background: var(--color-warn-soft);
  font-size: var(--text-sm);
}
.spec-page-refresh { min-height: 32px; padding: 0 var(--space-3); border: 1px solid var(--color-text); background: var(--color-surface); color: var(--color-text); font-weight: 600; cursor: pointer; &:disabled { opacity: 0.5; cursor: default; } }
.spec-page-none { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.spec-page-text {
  min-width: 0;
  padding: var(--space-4) 20px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: 15px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  & :deep(h1) { margin: 0 0 var(--space-3); font-size: 24px; line-height: 1.2; }
  & :deep(h2) { margin: var(--space-6) 0 var(--space-2); font-size: 18px; }
  & :deep(h3) { margin: var(--space-4) 0 var(--space-1); font-size: 15px; }
  & :deep(p), & :deep(ul), & :deep(ol), & :deep(pre), & :deep(table) { margin: 0 0 var(--space-3); }
  & :deep(ul), & :deep(ol) { padding-left: 20px; }
  & :deep(pre) { padding: var(--space-3); background: var(--color-surface-2); font-size: var(--text-sm); overflow-x: auto; overflow-wrap: normal; }
  & :deep(table) { display: block; max-width: 100%; border-collapse: collapse; overflow-x: auto; }
  & :deep(th), & :deep(td) { padding: 4px 10px; border: 1px solid var(--color-border); text-align: left; }
}
@media (max-width: 760px), (pointer: coarse) {
  .spec-page-select, .spec-page-refresh { min-height: 36px; }
}
</style>
