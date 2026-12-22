<script setup lang="ts">
import { computed } from 'vue'
import HtmlCard from '@/shared/HtmlCard.vue'
import TaskDraft from './TaskDraft.vue'
import { clock, count, duration } from '@/shared/format'
import { renderMarkdown } from '@/shared/markdown'
import { splitTask } from '@shared/taskdraft'
import { splitHtml } from '@shared/html'
import type { DiscussionDetail, DiscussionMessage, HandoffDraft } from '@shared/types'

/** The talk: what you said, what the agent said (with its HTML cards), and its steps folded into one line. */
const props = defineProps<{ discussion: DiscussionDetail }>()
const emit = defineEmits<{ task: [draft: HandoffDraft] }>()

type Item = { kind: 'message'; key: number; message: DiscussionMessage } | { kind: 'steps'; key: number; steps: string[] }

const items = computed(() => {
  const out: Item[] = []
  for (const m of props.discussion.messages) {
    const last = out.at(-1)
    const text = m.parts[0]?.kind === 'text' ? m.parts[0].text : ''
    if (m.role !== 'tool') out.push({ kind: 'message', key: m.id, message: m })
    else if (last?.kind === 'steps') last.steps.push(text)
    else out.push({ kind: 'steps', key: m.id, steps: [text] })
  }
  return out
})
const working = computed(() => props.discussion.status === 'running')
/** The reply so far. A page shows once it is whole. */
const live = computed(() => (working.value ? splitHtml(props.discussion.live.text, true) : []))
const lastSteps = computed(() => items.value.at(-1)?.kind === 'steps')
</script>

<template>
  <ol class="discussion-thread" aria-label="Discussion">
    <template v-for="(it, i) in items" :key="it.key">
      <li v-if="it.kind === 'steps'" class="discussion-thread-item">
        <details class="discussion-thread-steps">
          <summary class="discussion-thread-steps-head">
            <span v-if="working && i === items.length - 1" class="discussion-thread-pulse" aria-hidden="true" />
            <span class="discussion-thread-steps-last">{{ it.steps.at(-1) }}</span>
            <span v-if="it.steps.length > 1" class="discussion-thread-steps-more">+{{ it.steps.length - 1 }}</span>
          </summary>
          <ul class="discussion-thread-steps-list">
            <li v-for="(s, j) in it.steps" :key="j">{{ s }}</li>
          </ul>
        </details>
      </li>
      <li v-else class="discussion-thread-item" :class="`discussion-thread-item--${it.message.role}`">
        <template v-if="it.message.role === 'agent'">
          <template v-for="(p, j) in it.message.parts" :key="j">
            <HtmlCard v-if="p.kind === 'html'" :title="p.title" :url="p.url" />
            <template v-for="s in p.kind === 'text' ? [splitTask(p.text)] : []" v-else :key="s.text">
              <div v-if="s.text" class="discussion-thread-text" v-html="renderMarkdown(s.text)" />
              <TaskDraft v-if="s.task" :task="s.task" @open="emit('task', s.task)" />
            </template>
          </template>
          <p v-if="it.message.work" class="discussion-thread-work">Worked for {{ duration(it.message.work.ms) }} · {{ count(it.message.work.tokens) }} tokens</p>
        </template>
        <template v-else>
          <span v-if="it.message.role === 'you'" class="discussion-thread-who">you <time>{{ clock(Date.parse(it.message.at)) }}</time></span>
          <p v-for="(p, j) in it.message.parts" :key="j" class="discussion-thread-plain">{{ p.kind === 'text' ? p.text : '' }}</p>
        </template>
      </li>
    </template>

    <li v-if="working" class="discussion-thread-item">
      <template v-for="(p, j) in live" :key="j">
        <div v-if="p.kind === 'text'" class="discussion-thread-text" v-html="renderMarkdown(p.text)" />
        <p v-else class="discussion-thread-drawing"><span class="discussion-thread-pulse" aria-hidden="true" />Drawing a page…</p>
      </template>
      <p v-if="!live.length && !lastSteps" class="discussion-thread-drawing" role="status">
        <span class="discussion-thread-pulse" aria-hidden="true" />{{ discussion.agent }} is thinking…
      </p>
    </li>
  </ol>
</template>

<style scoped>
.discussion-thread { display: flex; flex-direction: column; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
.discussion-thread-item { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.discussion-thread-item:empty { display: none; }
.discussion-thread-item--you { gap: 2px; padding: var(--space-2) var(--space-3); border-left: 3px solid var(--color-select); background: var(--color-select-soft); }
.discussion-thread-who { font-family: var(--font-code); font-size: var(--text-xs); font-weight: 700; color: var(--color-text-muted); & time { font-weight: 400; } }
.discussion-thread-plain { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.discussion-thread-item--note { color: var(--color-text-muted); font-size: var(--text-sm); }
.discussion-thread-item--error { color: var(--color-important); font-size: var(--text-sm); }

.discussion-thread-text {
  min-width: 0;
  font-size: 15px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  & :deep(p), & :deep(ul), & :deep(ol), & :deep(pre), & :deep(table), & :deep(blockquote) { margin: 0 0 var(--space-3); }
  & :deep(:last-child) { margin-bottom: 0; }
  & :deep(ul), & :deep(ol) { padding-left: 20px; }
  & :deep(li) { margin-bottom: 2px; }
  & :deep(a) { color: var(--color-text); text-underline-offset: 3px; }
  & :deep(code) { padding: 0 3px; background: var(--color-surface-2); font-size: 0.92em; }
  & :deep(pre) { padding: var(--space-3); background: var(--color-surface-2); font-size: var(--text-sm); overflow-x: auto; overflow-wrap: normal; }
  & :deep(pre code) { padding: 0; }
  & :deep(table) { display: block; width: fit-content; max-width: 100%; border-collapse: collapse; font-size: var(--text-md); overflow-x: auto; overflow-wrap: normal; }
  & :deep(th), & :deep(td) { padding: 4px 10px; border: 1px solid var(--color-border); text-align: left; vertical-align: top; }
  & :deep(blockquote) { padding-left: var(--space-3); border-left: 2px solid var(--color-border); color: var(--color-text-muted); }
}

/* What the reply took. */
.discussion-thread-work { margin: 0; font-family: var(--font-code); font-size: var(--text-xs); color: var(--color-text-muted); }
.discussion-thread-steps { min-width: 0; font-family: var(--font-code); font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-thread-steps-head { display: flex; align-items: center; gap: var(--space-2); min-height: 24px; cursor: pointer; list-style: none; &::-webkit-details-marker { display: none; } &:hover { color: var(--color-text); } }
.discussion-thread-steps-last { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discussion-thread-steps-more { flex: none; padding: 0 5px; border: 1px solid var(--color-border); font-size: var(--text-xs); }
.discussion-thread-steps-list { margin: var(--space-1) 0 0; padding: 0 0 0 var(--space-3); border-left: 1px solid var(--color-border); list-style: none; overflow-wrap: anywhere; }

.discussion-thread-drawing { display: flex; align-items: center; gap: var(--space-2); margin: 0; font-family: var(--font-code); font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-thread-pulse { flex: none; width: 8px; height: 8px; background: var(--color-select); animation: discussion-thread-pulse 1s steps(2) infinite; }
@keyframes discussion-thread-pulse { 50% { opacity: 0.2; } }
@media (max-width: 760px), (pointer: coarse) {
  .discussion-thread-steps-head { min-height: 36px; }
}
</style>
