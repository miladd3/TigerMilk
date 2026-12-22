<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import RunLog from './RunLog.vue'
import SentPrompts from './SentPrompts.vue'
import SpecPage from './SpecPage.vue'
import SpecTalk from './SpecTalk.vue'
import VerifyPanel from './VerifyPanel.vue'
import { EFFECT_LABEL, clock, stageLabel } from '@/lib/format'
import { renderMarkdown } from '@/lib/markdown'
import { specEdits } from '@/lib/spec'
import type { TimelineItem } from '@/composables/useTimeline'
import type { Approval, Run, RunEvent } from '@shared/types'

/** The task as one conversation: what the human said, what the agents said and did, the gates passed. */
const props = defineProps<{
  items: TimelineItem[]
  /** Latest tool call per running run ("Edit src/billing/retry.ts") and when anything last happened. */
  activity: Map<number, { text?: string; at: string }>
  openRuns: Set<number>
  logs: Map<number, RunEvent[]>
  logErrors: Map<number, string>
  /** Paths still locked, so a "reverted" note can offer to unlock them. */
  lockedPaths: string[]
  task: { id: number; title: string; specChatId?: number }
}>()
const emit = defineEmits<{ toggleRun: [runId: number]; unlock: [path: string] }>()

const who = (r: Run) => (r.noAgent ? 'factory' : r.agent)
function runStatus(r: Run): string {
  if (r.status === 'running') return 'working'
  if (r.status === 'queued') return r.attempt ? `retry ${r.attempt} queued` : 'queued'
  if (r.status === 'waiting_limit') return r.resumeAt ? `paused for the plan limit until ${clock(r.resumeAt)}` : 'paused for the plan limit'
  if (r.status === 'failed') return 'failed'
  if (r.status === 'cancelled') return r.error ?? 'stopped'
  return 'done'
}
function approvalText(a: Approval): string {
  if (a.gate === 'merge') return a.comment === 'merged on GitHub' ? 'Merged on GitHub' : a.comment === 'merged by hand' ? 'You merged it by hand' : 'You merged it'
  if (a.gate === 'code_review') return a.decision === 'approved' ? (a.comment === 'gate off' ? 'Code review is off: the PR opened by itself' : 'You approved the code') : 'You asked for changes to the code'
  return a.decision === 'approved' ? 'You approved the spec' : 'You asked for a new spec'
}

const running = computed(() => {
  for (let i = props.items.length - 1; i >= 0; i--) {
    const it = props.items[i]
    if (it.kind === 'run' && (it.run.status === 'running' || it.run.status === 'queued')) return it.run
  }
  return null
})
// The "last activity" line counts up while the page is open.
const now = ref(Date.now())
const tick = setInterval(() => (now.value = Date.now()), 15_000)
onBeforeUnmount(() => clearInterval(tick))
/** No sign of life for this long: say so, so a stuck agent stands out. Nothing is stopped. */
const QUIET_MS = 10 * 60_000
const working = computed(() => {
  const r = running.value
  if (!r || r.status !== 'running') return null
  const live = props.activity.get(r.id)
  const at = Date.parse(live?.at ?? r.lastActivityAt ?? r.startedAt)
  const minutes = Math.max(0, Math.floor((now.value - at) / 60_000))
  return {
    text: live?.text ?? r.lastActivity ?? 'Working…',
    ago: minutes < 1 ? 'just now' : `${minutes} min ago`,
    quiet: now.value - at > QUIET_MS ? `No activity for ${minutes} min. If it looks stuck, send it a message below.` : null,
  }
})

/** A note continues its run's block: no new speaker label. */
function continues(i: number): boolean {
  const it = props.items[i]
  const prev = props.items[i - 1]
  return it.kind === 'note' && !!prev && (prev.kind === 'note' || prev.kind === 'run') && prev.run.id === it.run.id
}
</script>

<template>
  <ol class="task-thread" aria-label="Conversation">
    <li
      v-for="(it, i) in items"
      :key="it.key"
      class="task-thread-item"
      :class="[`task-thread-item--${it.kind}`, { 'task-thread-item--continued': continues(i) }]"
    >
      <!-- the human -->
      <template v-if="it.kind === 'prompt' || it.kind === 'message'">
        <span class="task-thread-who task-thread-who--you">you <time class="task-thread-time">{{ clock(Date.parse(it.at)) }}</time></span>
        <div class="task-thread-you">
          <template v-if="it.kind === 'prompt'">
            <p class="task-thread-prompt-title">{{ it.title }}</p>
            <p v-if="it.body" class="task-thread-text">{{ it.body }}</p>
          </template>
          <template v-else>
            <p class="task-thread-text">{{ it.message.text }}</p>
            <span class="task-thread-effect">{{ EFFECT_LABEL[it.message.effect] }}</span>
          </template>
        </div>
      </template>

      <!-- a stage run starts -->
      <template v-else-if="it.kind === 'run'">
        <span class="task-thread-who">{{ who(it.run) }} <time class="task-thread-time">{{ clock(Date.parse(it.at)) }}</time></span>
        <div class="task-thread-run">
          <span class="task-thread-stage">{{ stageLabel(it.run.stage) }}</span>
          <span class="task-thread-status" :class="`task-thread-status--${it.run.status}`">{{ runStatus(it.run) }}</span>
          <span v-if="it.run.tokens" class="task-thread-meta">{{ it.run.tokens.toLocaleString() }} tokens</span>
          <button
            class="task-thread-log-toggle"
            type="button"
            :aria-expanded="openRuns.has(it.run.id)"
            @click="emit('toggleRun', it.run.id)"
          >{{ openRuns.has(it.run.id) ? 'Hide log' : 'Log' }}</button>
          <p v-if="it.run.error && it.run.status === 'failed'" class="task-thread-error">{{ it.run.error }}</p>
          <RunLog
            v-if="openRuns.has(it.run.id)"
            class="task-thread-log"
            :events="logs.get(it.run.id)"
            :error="logErrors.get(it.run.id)"
          />
          <SentPrompts v-if="openRuns.has(it.run.id) && !it.run.noAgent" class="task-thread-log" :run-id="it.run.id" />
        </div>
      </template>

      <!-- what an agent said -->
      <template v-else-if="it.kind === 'note'">
        <span class="task-thread-who">{{ continues(i) ? '' : who(it.run) }}</span>
        <div v-if="it.event.kind === 'locked'" class="task-thread-locked" role="status">
          <p class="task-thread-text">
            The agent changed {{ it.event.text.split('\n').length === 1 ? 'a path' : 'paths' }} you locked. Factory put
            {{ it.event.text.split('\n').length === 1 ? 'it' : 'them' }} back and told the agent.
          </p>
          <ul class="task-thread-locked-list">
            <li v-for="p in it.event.text.split('\n')" :key="p" class="task-thread-locked-path">
              <code>{{ p }}</code>
              <button
                v-if="lockedPaths.some((l) => l === p || p.startsWith(l.replace(/\*.*$/, '')))"
                class="task-thread-unlock"
                type="button"
                @click="emit('unlock', lockedPaths.find((l) => l === p || p.startsWith(l.replace(/\*.*$/, '')))!)"
              >Let it change this</button>
            </li>
          </ul>
        </div>
        <p v-else-if="it.event.kind === 'error'" class="task-thread-error">{{ it.event.text }}</p>
        <div v-else class="task-thread-note" v-html="renderMarkdown(it.event.text)" />
      </template>

      <!-- the spec, once decided -->
      <template v-else-if="it.kind === 'spec'">
        <span class="task-thread-who">spec</span>
        <details class="task-thread-card task-thread-spec">
          <summary class="task-thread-card-head">
            <span class="task-thread-card-title">Spec</span>
            <span v-if="it.approved" class="task-thread-badge task-thread-badge--ok">✓ You approved · {{ clock(Date.parse(it.approved.at)) }}</span>
            <span class="task-thread-spec-goal">{{ it.spec.goal }}</span>
          </summary>
          <div class="task-thread-card-body">
            <SpecPage v-if="it.page" :page="it.page" :drafts="it.drafts" :title="task.title" :stale="it.page.stale" />
            <ul class="task-thread-criteria">
              <li v-for="(c, j) in it.spec.criteria" :key="j">{{ c }}</li>
            </ul>
            <div class="task-thread-chips">
              <span
                v-for="t in it.spec.touchMap"
                :key="t.path"
                class="task-thread-chip"
                :class="t.locked ? 'task-thread-chip--locked' : `task-thread-chip--${t.class}`"
              ><span class="task-thread-chip-dot" />{{ t.locked ? `🔒 ${t.path}` : t.path }}</span>
            </div>
            <p v-if="it.original && specEdits(it.original, it.spec).length" class="task-thread-meta">
              You {{ specEdits(it.original, it.spec).join(', ') }}.
            </p>
            <SpecTalk :task-id="task.id" :chat-id="task.specChatId ?? 0" />
          </div>
        </details>
      </template>

      <!-- checks -->
      <template v-else-if="it.kind === 'verify'">
        <span class="task-thread-who">checks</span>
        <details class="task-thread-card">
          <summary class="task-thread-card-head">
            <span class="task-thread-card-title">Checks</span>
            <span class="task-thread-badge" :class="it.report.ok ? 'task-thread-badge--ok' : 'task-thread-badge--fail'">
              {{ it.report.ok ? '✓ Passed' : '✗ Failed' }}
            </span>
            <span v-if="it.report.ai" class="task-thread-meta">
              AI review: {{ it.report.ai.summary }}
            </span>
          </summary>
          <VerifyPanel class="task-thread-verify" :report="it.report" />
        </details>
      </template>

      <template v-else-if="it.kind === 'approval'">
        <span class="task-thread-who task-thread-who--you">you</span>
        <p class="task-thread-approval" :class="`task-thread-approval--${it.approval.decision}`">
          {{ approvalText(it.approval) }}<template v-if="it.approval.comment && it.approval.decision !== 'approved'">: {{ it.approval.comment }}</template>
        </p>
      </template>
    </li>

    <li v-if="running" class="task-thread-item task-thread-item--working" aria-live="polite">
      <span class="task-thread-who">{{ who(running) }}</span>
      <p class="task-thread-working">
        <span class="task-thread-pulse" aria-hidden="true" />
        <template v-if="running.status === 'queued'">Waiting for a free slot…</template>
        <template v-else-if="working">{{ working.text }} <span class="task-thread-ago">· {{ working.ago }}</span></template>
      </p>
      <p v-if="working?.quiet" class="task-thread-quiet" role="status">{{ working.quiet }}</p>
    </li>
  </ol>
</template>

<style scoped>
.task-thread { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-3); }
.task-thread-item { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: var(--space-3); align-items: start; }
.task-thread-item--continued { margin-top: calc(-1 * var(--space-2)); }
.task-thread-who {
  padding-top: 2px;
  font-family: var(--font-code);
  font-size: var(--text-xs);
  font-weight: 700;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.task-thread-who--you { color: var(--color-select); }
.task-thread-time { display: block; font-weight: 400; }
.task-thread-you { padding-left: var(--space-3); border-left: 3px solid var(--color-select); min-width: 0; }
.task-thread-prompt-title { margin: 0; font-weight: 700; overflow-wrap: anywhere; }
.task-thread-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.task-thread-effect { font-size: var(--text-xs); color: var(--color-text-muted); }

.task-thread-run {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-1) var(--space-3);
  padding-bottom: var(--space-1);
  border-bottom: 1px dashed var(--color-border);
  min-width: 0;
}
.task-thread-stage { font-weight: 700; font-size: var(--text-sm); }
.task-thread-status { font-size: var(--text-sm); color: var(--color-text-muted); }
.task-thread-status--running { color: var(--color-select); font-weight: 700; }
.task-thread-status--done { color: var(--color-ok); }
.task-thread-status--failed { color: var(--color-important); font-weight: 700; }
.task-thread-status--waiting_limit { color: var(--color-warn); font-weight: 700; }
.task-thread-meta { font-size: var(--text-xs); color: var(--color-text-muted); overflow-wrap: anywhere; }
.task-thread-log-toggle {
  margin-left: auto;
  padding: 0;
  border: none;
  background: none;
  font-size: var(--text-xs);
  text-decoration: underline;
  cursor: pointer;
}
.task-thread-log { flex-basis: 100%; border: 1px solid var(--color-border); }

.task-thread-note {
  min-width: 0;
  overflow-wrap: anywhere;
  & :deep(p) { margin: 0 0 var(--space-1); }
  & :deep(p:last-child) { margin-bottom: 0; }
  & :deep(ul) { margin: 0 0 var(--space-1); padding-left: 18px; }
  & :deep(code) { font-family: var(--font-code); font-size: 0.92em; padding: 0 3px; background: var(--color-surface-2); }
  & :deep(pre) { margin: 0; padding: var(--space-2); background: var(--color-surface-2); overflow-x: auto; }
}
.task-thread-error { flex-basis: 100%; margin: 0; color: var(--color-important); font-size: var(--text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }

.task-thread-locked { padding: var(--space-2) var(--space-3); border: 1px solid var(--color-warn); background: var(--color-warn-soft); min-width: 0; }
.task-thread-locked-list { margin: var(--space-2) 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-1); }
.task-thread-locked-path { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); & code { font-family: var(--font-name); font-size: var(--text-sm); overflow-wrap: anywhere; } }
.task-thread-unlock {
  min-height: 28px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-text);
  background: var(--color-surface);
  font-size: var(--text-xs);
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}

.task-thread-card { border: 1px solid var(--color-border); background: var(--color-surface); min-width: 0; }
.task-thread-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  list-style: none;
  &::-webkit-details-marker { display: none; }
  &::after { content: '▸'; margin-left: auto; color: var(--color-text-muted); }
}
.task-thread-card[open] > .task-thread-card-head { border-bottom: 1px solid var(--color-border); &::after { content: '▾'; } }
.task-thread-card-title { font-weight: 700; font-size: var(--text-sm); }
.task-thread-card-body { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); font-size: var(--text-sm); }
.task-thread-spec-goal { flex-basis: 100%; font-size: var(--text-sm); overflow-wrap: anywhere; }
.task-thread-badge { padding: 0 6px; border: 1px solid currentColor; font-size: var(--text-xs); font-weight: 700; }
.task-thread-badge--ok { color: var(--color-ok); background: var(--color-ok-soft); }
.task-thread-badge--fail { color: var(--color-important); background: var(--color-important-soft); }
.task-thread-criteria { margin: 0; padding-left: 18px; }
.task-thread-chips { display: flex; flex-wrap: wrap; gap: var(--space-1); }
.task-thread-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 7px;
  border: 1px solid var(--color-border);
  font-family: var(--font-name);
  font-size: var(--text-xs);
  overflow-wrap: anywhere;
}
.task-thread-chip-dot { width: 7px; height: 7px; background: currentColor; flex: none; }
.task-thread-chip--important { border-color: var(--color-important); & .task-thread-chip-dot { color: var(--color-important); } }
.task-thread-chip--boring .task-thread-chip-dot { color: var(--color-boring); }
.task-thread-chip--locked { border-color: var(--color-select); background: var(--color-select-soft); & .task-thread-chip-dot { display: none; } }
.task-thread-verify { border: none; }

.task-thread-approval { margin: 0; font-size: var(--text-sm); font-weight: 600; white-space: pre-wrap; overflow-wrap: anywhere; }
.task-thread-approval--approved { color: var(--color-ok); }
.task-thread-approval--changes_requested { color: var(--color-text); }

.task-thread-ago { white-space: nowrap; }
.task-thread-quiet { grid-column: 2; margin: 0; color: var(--color-warn); font-size: var(--text-sm); }
.task-thread-working { display: flex; align-items: center; gap: var(--space-2); margin: 0; font-family: var(--font-code); font-size: var(--text-sm); color: var(--color-text-muted); overflow-wrap: anywhere; }
.task-thread-pulse { width: 8px; height: 8px; flex: none; background: var(--color-select); animation: task-thread-pulse 1s steps(2) infinite; }
@keyframes task-thread-pulse { 50% { opacity: 0.2; } }

@media (max-width: 760px) {
  .task-thread-item { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .task-thread-quiet { grid-column: auto; }
  .task-thread-item--continued .task-thread-who { display: none; }
  .task-thread-time { display: inline; margin-left: 4px; }
  .task-thread-log-toggle, .task-thread-unlock { min-height: 36px; }
  .task-thread-card-head { min-height: 40px; }
}
</style>
