<script setup lang="ts">
import { computed } from 'vue'
import AskCard from './AskCard.vue'
import HtmlCard from '@/shared/HtmlCard.vue'
import TaskDraft from './TaskDraft.vue'
import { clock, count, duration } from '@/shared/format'
import { renderMarkdown } from '@/shared/markdown'
import { readQuestions } from '@shared/questions'
import { splitTask } from '@shared/taskdraft'
import { splitHtml } from '@shared/html'
import type { DiscussionDetail, DiscussionMessage, HandoffDraft, Subagent, Question } from '@shared/types'

/** The talk: what you said, what the agent said (with its HTML cards), and its steps folded into one line, and its subagents. */
const props = defineProps<{ discussion: DiscussionDetail }>()
const emit = defineEmits<{ task: [draft: HandoffDraft]; answer: [text: string] }>()

type Item = { kind: 'message'; key: number; message: DiscussionMessage } | { kind: 'ask'; key: number; questions: Question[] } | { kind: 'steps'; key: number; steps: string[] } | { kind: 'subagents'; key: number; subagents: Subagent[] }

const items = computed(() => {
  const out: Item[] = []
  for (const m of props.discussion.messages) {
    const last = out.at(-1)
    const text = m.parts[0]?.kind === 'text' ? m.parts[0].text : ''
    const questions = m.role === 'agent' && readQuestions(text)
    if (questions) out.push({ kind: 'ask', key: m.id, questions })
    else if (m.subagent && last?.kind === 'subagents') last.subagents.push(m.subagent)
    else if (m.subagent) out.push({ kind: 'subagents', key: m.id, subagents: [m.subagent] })
    else if (m.role !== 'tool') out.push({ kind: 'message', key: m.id, message: m })
    else if (last?.kind === 'steps') last.steps.push(text)
    else out.push({ kind: 'steps', key: m.id, steps: [text] })
  }
  return out
})
/** Your message, with its attached images as a number: their paths are for the agent. */
function yours(m: DiscussionMessage) {
  const text = m.parts[0]?.kind === 'text' ? m.parts[0].text : ''
  const [, said, files] = text.match(/^([\s\S]*)\n\nAttached images: (.*)$/) ?? [, text, '']
  return { said, images: files ? files.split(', ').length : 0 }
}
const lastSaid = computed(() => Math.max(0, ...props.discussion.messages.filter((m) => m.role === 'you').map((m) => m.id)))
const working = computed(() => props.discussion.status === 'running')
/** The reply so far. A page shows once it is whole. */
const live = computed(() => (working.value ? splitHtml(props.discussion.live.text, true) : []))
/** The last item already shows what goes on. */
const busyItem = computed(() => {
  const last = items.value.at(-1)
  return last?.kind === 'steps' || (last?.kind === 'subagents' && last.subagents.some((h) => h.state === 'running'))
})
const SUBAGENT = { completed: 'Done', failed: 'Failed', stopped: 'Stopped' }
const doing = (h: Subagent) => (h.state === 'running' ? h.steps.at(-1) ?? 'Starting' : SUBAGENT[h.state])
</script>

<template>
  <ol class="discussion-thread" aria-label="Discussion">
    <template v-for="(it, i) in items" :key="it.key">
      <li v-if="it.kind === 'steps'" class="discussion-thread-item">
        <details class="discussion-thread-steps">
          <summary class="discussion-thread-steps-head">
            <span v-if="working && i === items.length - 1" class="discussion-thread-pulse" aria-hidden="true" />
            <span class="discussion-thread-steps-last">{{ it.steps.at(-1) }}</span>
            <span v-if="it.steps.length > 1" class="discussion-thread-steps-more">and {{ it.steps.length - 1 }} more</span>
          </summary>
          <ul class="discussion-thread-steps-list">
            <li v-for="(s, j) in it.steps" :key="j">{{ s }}</li>
          </ul>
        </details>
      </li>
      <li v-else-if="it.kind === 'subagents'" class="discussion-thread-item">
        <ul class="discussion-thread-subagents" aria-label="Subagents">
          <li v-for="(h, j) in it.subagents" :key="j">
            <details class="discussion-thread-steps">
              <summary class="discussion-thread-steps-head">
                <span class="discussion-thread-dot" :class="h.state === 'running' ? 'discussion-thread-pulse' : `discussion-thread-dot--${h.state}`" aria-hidden="true" />
                <span class="discussion-thread-subagent-title">{{ h.title }}</span>
                <span class="discussion-thread-steps-last">{{ doing(h) }}</span>
              </summary>
              <div class="discussion-thread-subagent-body">
                <ul class="discussion-thread-steps-list">
                  <li v-for="(s, k) in h.steps" :key="k">{{ s }}</li>
                </ul>
                <div v-if="h.report" class="discussion-thread-text" v-html="renderMarkdown(h.report)" />
              </div>
            </details>
          </li>
        </ul>
      </li>
      <li v-else-if="it.kind === 'ask'" class="discussion-thread-item">
        <AskCard :questions="it.questions" :answered="lastSaid > it.key" @answer="emit('answer', $event)" />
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
          <p v-if="it.message.work" class="discussion-thread-work">Worked for {{ duration(it.message.work.ms) }} · {{ count(it.message.work.tokens) }} tokens · {{ clock(Date.parse(it.message.at)) }}</p>
        </template>
        <template v-else-if="it.message.role === 'you'">
          <p class="discussion-thread-plain">{{ yours(it.message).said }}</p>
          <span v-if="yours(it.message).images" class="discussion-thread-images">{{ yours(it.message).images }} image{{ yours(it.message).images === 1 ? '' : 's' }} attached</span>
        </template>
        <template v-else>
          <p v-for="(p, j) in it.message.parts" :key="j" class="discussion-thread-plain">{{ p.kind === 'text' ? p.text : '' }}</p>
        </template>
      </li>
    </template>

    <li v-if="working" class="discussion-thread-item">
      <template v-for="(p, j) in live" :key="j">
        <div v-if="p.kind === 'text'" class="discussion-thread-text" v-html="renderMarkdown(p.text)" />
        <p v-else class="discussion-thread-drawing"><span class="discussion-thread-pulse" aria-hidden="true" />Drawing a page…</p>
      </template>
      <p v-if="!live.length && !busyItem" class="discussion-thread-drawing" role="status">
        <span class="discussion-thread-pulse" aria-hidden="true" />{{ discussion.agent }} is thinking…
      </p>
    </li>
  </ol>
</template>

<style scoped>
.discussion-thread { display: flex; flex-direction: column; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
.discussion-thread-item { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.discussion-thread-item:empty { display: none; }
/* You are on the right, in a quiet bubble; the agent is plain text over the full width. */
.discussion-thread-item--you { align-self: flex-end; gap: var(--space-1); max-width: 85%; margin-top: var(--space-3); padding: 10px var(--space-4); background: var(--color-surface-2); font-size: 15px; line-height: 1.5; }
.discussion-thread-plain { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.discussion-thread-images { font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-thread-item--note { color: var(--color-text-muted); font-size: var(--text-sm); }
.discussion-thread-item--error { color: var(--color-important); font-size: var(--text-sm); }

.discussion-thread-text {
  min-width: 0;
  font-size: 15px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  & :deep(p), & :deep(ul), & :deep(ol), & :deep(pre), & :deep(table), & :deep(blockquote) { margin: 0 0 var(--space-3); }
  & :deep(:last-child) { margin-bottom: 0; }
  & :deep(ul), & :deep(ol) { padding-left: 20px; }
  & :deep(li) { margin-bottom: 2px; }
  & :deep(a) { color: var(--color-text); text-underline-offset: 3px; }
  & :deep(code) { padding: 1px 5px; background: var(--color-surface-2); font-size: 0.9em; }
  & :deep(pre) { padding: var(--space-3) var(--space-4); background: var(--color-surface-2); font-size: var(--text-sm); overflow-x: auto; overflow-wrap: normal; }
  & :deep(pre code) { padding: 0; }
  & :deep(table) { display: block; width: fit-content; max-width: 100%; border-collapse: collapse; font-size: var(--text-md); overflow-x: auto; overflow-wrap: normal; }
  & :deep(th), & :deep(td) { padding: 6px 24px 6px 0; border-bottom: 1px solid var(--color-border); text-align: left; vertical-align: top; }
  & :deep(tbody tr:last-child td) { border-bottom: none; }
  & :deep(blockquote) { padding-left: var(--space-3); border-left: 2px solid var(--color-border); color: var(--color-text-muted); }
}

/* What the reply took, and what the agent did: there when you look for it. */
.discussion-thread-work { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-thread-steps { min-width: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-thread-steps-head { display: flex; align-items: center; gap: var(--space-2); min-height: 24px; cursor: pointer; list-style: none; &::-webkit-details-marker { display: none; } &:hover { color: var(--color-text); } }
.discussion-thread-steps-last { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discussion-thread-steps-more { flex: none; opacity: 0.7; }
.discussion-thread-steps-list { margin: var(--space-1) 0 0; padding: 0; font-family: var(--font-code); line-height: 1.7; list-style: none; overflow-wrap: anywhere; }

.discussion-thread-subagents { display: flex; flex-direction: column; margin: 0; padding: var(--space-2) var(--space-4); background: var(--color-surface-2); list-style: none; }
.discussion-thread-subagents .discussion-thread-steps-head { min-height: 32px; }
.discussion-thread-subagent-title { flex: none; max-width: 60%; overflow: hidden; color: var(--color-text); text-overflow: ellipsis; white-space: nowrap; }
.discussion-thread-subagent-body { display: flex; flex-direction: column; gap: var(--space-3); padding: 0 0 var(--space-3) var(--space-4); color: var(--color-text); }
.discussion-thread-dot { flex: none; width: 8px; height: 8px; background: var(--color-text-muted); }
.discussion-thread-dot--completed { background: var(--color-ok); }
.discussion-thread-dot--failed { background: var(--color-important); }

.discussion-thread-drawing { display: flex; align-items: center; gap: var(--space-2); margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.discussion-thread-pulse { flex: none; width: 8px; height: 8px; background: var(--color-select); animation: discussion-thread-pulse 1.4s ease-in-out infinite; }
@keyframes discussion-thread-pulse { 50% { opacity: 0.25; } }
@media (max-width: 760px), (pointer: coarse) {
  .discussion-thread-steps-head, .discussion-thread-subagents .discussion-thread-steps-head { min-height: 36px; }
}
</style>
