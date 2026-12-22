<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppBar from '@/shared/AppBar.vue'
import MessageBox from '@/shared/MessageBox.vue'
import DiscussionPull from './DiscussionPull.vue'
import DiscussionThread from './DiscussionThread.vue'
import HandoffForm from './HandoffForm.vue'
import ModelPicker from './ModelPicker.vue'
import { useDiscussion } from './useDiscussion'
import { useModels } from './useModels'
import { STATE_LABEL, clock, count } from '@/shared/format'
import type { HandoffDraft } from '@shared/types'

const route = useRoute()
const router = useRouter()
const id = computed(() => Number(route.params.id))
const { discussion, loadError, busy, error, send, setModel, stop, resume, recheck, merge, openPull, makeTask, draft, remove } = useDiscussion(() => id.value)

const working = computed(() => discussion.value?.status === 'running')
const openPr = computed(() => discussion.value?.pr?.state === 'open')
const canPr = computed(() => !!discussion.value?.unpushed && !openPr.value && !discussion.value.prProblem)

// The agent stays the same, because it holds the talk; its model can change between replies.
const allModels = useModels(() => discussion.value?.repo.id)
const models = computed(() => allModels.value.filter((a) => a.agent === discussion.value?.agent))
const pick = computed({
  get: () => ({ agent: discussion.value!.agent, model: discussion.value!.model ?? '', effort: discussion.value!.effort ?? '' }),
  set: (p) => void setModel(p.model, p.effort),
})

const form = ref<'pr' | 'task' | null>(null)
/** The task the agent wrote in the chat; without one, the form asks for a draft. */
const written = ref<HandoffDraft>()
function openForm(kind: 'pr' | 'task', d?: HandoffDraft) {
  written.value = d
  form.value = kind
}
const confirmDelete = ref(false)
watch(id, () => { form.value = null; confirmDelete.value = false })

async function onSend(text: string, done: () => void, images: string[]) {
  follow.value = true
  if (await send(text, images)) done()
}
async function onSubmit(d: HandoffDraft) {
  if (form.value === 'pr') {
    if (await openPull(d)) form.value = null
  } else {
    const task = await makeTask(d)
    if (task) router.push(`/tasks/${task.id}`)
  }
}
async function onDelete() {
  if (await remove()) router.push('/discussions')
}

// Stay at the end while the reply grows, unless the reader scrolled up.
const main = ref<HTMLElement>()
const follow = ref(true)
let lastTop = 0
const atEnd = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80
const toEnd = () => window.scrollTo({ top: document.documentElement.scrollHeight })
function onScroll() {
  if (atEnd()) follow.value = true
  else if (window.scrollY < lastTop) follow.value = false
  lastTop = window.scrollY
}
const grown = new ResizeObserver(() => { if (follow.value) toEnd() })
onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true })
  grown.observe(main.value!)
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll)
  grown.disconnect()
})
watch(form, (f) => { if (f) void nextTick(toEnd) })
</script>

<template>
  <div class="discussion-view">
    <AppBar :settings-to="discussion ? `/repos/${discussion.repo.id}/settings` : undefined" />
    <main ref="main" class="discussion-view-main">
      <p v-if="loadError && !discussion" class="discussion-view-error" role="alert">Could not load this discussion: {{ loadError }}</p>
      <template v-if="discussion">
        <header class="discussion-view-header">
          <div class="discussion-view-heading">
            <h1 class="discussion-view-title">{{ discussion.title }}</h1>
            <p class="discussion-view-meta">
              {{ discussion.repo.name }}
              <template v-if="discussion.changes.length"> · {{ discussion.changes.length }} file{{ discussion.changes.length === 1 ? '' : 's' }} changed</template>
            </p>
          </div>
          <div v-if="confirmDelete" class="discussion-view-actions">
            <span>Delete it{{ discussion.unpushed ? ' and its code' : '' }}?</span>
            <button class="discussion-view-action discussion-view-action--danger" type="button" :disabled="busy" @click="onDelete">Yes</button>
            <button class="discussion-view-action" type="button" @click="confirmDelete = false">No</button>
          </div>
          <div v-else class="discussion-view-actions">
            <button class="discussion-view-action" type="button" @click="confirmDelete = true">Delete</button>
            <button class="discussion-view-action" type="button" :disabled="busy" @click="openForm('task')">Make a task</button>
            <button v-if="canPr && form !== 'pr'" class="discussion-view-action discussion-view-action--main" type="button" :disabled="working || busy" @click="openForm('pr')">Open PR</button>
          </div>
        </header>

        <p v-if="discussion.unpushed && discussion.prProblem" class="discussion-view-meta">No pull request from here: {{ discussion.prProblem }}</p>

        <DiscussionThread :discussion="discussion" @task="openForm('task', $event)" />

        <p v-if="discussion.status === 'waiting_limit'" class="discussion-view-limit" role="status">
          Paused for the plan limit until {{ clock(discussion.limitUntil ?? 0) }}. It goes on by itself.
        </p>
        <div v-if="discussion.status === 'interrupted'" class="discussion-view-interrupted">
          <span>The agent was interrupted.</span>
          <button class="discussion-view-action discussion-view-action--main" type="button" :disabled="busy" @click="resume">Continue</button>
        </div>

        <ul v-if="discussion.tasks.length" class="discussion-view-tasks" aria-label="Tasks from this discussion">
          <li v-for="t in discussion.tasks" :key="t.id">
            <RouterLink class="discussion-view-task" :to="`/tasks/${t.id}`">
              <span class="discussion-view-task-title">Task #{{ t.id }} {{ t.title }}</span>
              <span class="discussion-view-task-state">{{ STATE_LABEL[t.state] }}</span>
            </RouterLink>
          </li>
        </ul>
        <DiscussionPull v-if="openPr" :discussion="discussion" :busy="busy" @update="openPull()" @recheck="recheck" @merge="merge" />
        <HandoffForm v-if="form" :key="`${form} ${written?.title}`" :kind="form" :fallback-title="discussion.title" :draft="async () => written ?? draft(form!)" :busy="busy" :error="error" @submit="onSubmit" @cancel="form = null" />

        <div class="discussion-view-composer">
          <MessageBox
            label="Message the agent"
            :placeholder="working ? 'Say something while it works' : 'Reply'"
            :rows="1"
            attach
            :busy="busy"
            :stoppable="working || discussion.status === 'waiting_limit'"
            :error="form ? null : error"
            @send="onSend"
            @stop="stop"
          >
            <ModelPicker v-model="pick" :agents="models" />
          </MessageBox>
          <p class="discussion-view-used">
            <template v-if="discussion.used">
              <span v-if="discussion.used.context !== undefined">{{ Math.round(discussion.used.context) }}% context</span>
              <span>{{ count(discussion.used.tokens) }} tokens</span>
              <span v-if="discussion.used.costUsd" title="Claude's own estimate at API prices. A plan is not charged per message.">≈ ${{ discussion.used.costUsd.toFixed(2) }}</span>
            </template>
          </p>
        </div>
      </template>
    </main>
  </div>
</template>

<style scoped>
.discussion-view { display: flex; flex-direction: column; min-height: 100dvh; }
.discussion-view-main { flex: 1; display: flex; flex-direction: column; gap: var(--space-4); width: min(752px, 100%); margin: 0 auto; padding: 0 var(--space-4); }
.discussion-view-error { margin: 0; color: var(--color-important); }
/* The title and what you can do next stay in reach while the talk scrolls. */
.discussion-view-header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: var(--space-1) var(--space-4); padding: var(--space-4) 0 var(--space-3); background: var(--color-bg); }
.discussion-view-heading { min-width: 0; }
.discussion-view-title { margin: 0; font-size: 16px; font-weight: 650; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discussion-view-meta { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.discussion-view-actions { flex: none; display: flex; align-items: center; gap: 2px; font-size: var(--text-sm); }
.discussion-view-action {
  min-height: 32px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-control);
  background: none;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  cursor: pointer;
  &:hover:not(:disabled) { background: var(--color-surface-2); color: var(--color-text); }
  &:disabled { opacity: 0.45; cursor: default; }
}
.discussion-view-action--main, .discussion-view-action--main:hover:not(:disabled) { margin-left: var(--space-1); background: var(--color-accent); color: var(--color-accent-text); font-weight: 600; }
.discussion-view-action--danger, .discussion-view-action--danger:hover:not(:disabled) { color: var(--color-important); font-weight: 600; }
.discussion-view-limit { margin: 0; padding: var(--space-3) var(--space-4); border-radius: var(--radius-control); background: var(--color-warn-soft); font-size: var(--text-sm); }
.discussion-view-interrupted { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); color: var(--color-text-muted); font-size: var(--text-sm); }
.discussion-view-tasks { margin: 0; padding: 0; list-style: none; }
.discussion-view-task { display: flex; align-items: center; gap: var(--space-3); min-height: 40px; padding: var(--space-2) var(--space-4); border-radius: var(--radius-control); background: var(--color-surface-2); color: var(--color-text); font-size: var(--text-sm); text-decoration: none; &:hover .discussion-view-task-title { text-decoration: underline; text-underline-offset: 3px; } }
.discussion-view-tasks li + li { margin-top: var(--space-1); }
.discussion-view-task-title { flex: 1; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.discussion-view-task-state { flex: none; color: var(--color-text-muted); }
/* Always in reach at the bottom of the window. */
.discussion-view-composer { position: sticky; bottom: 0; margin-top: auto; padding: var(--space-2) 0; background: var(--color-bg); }
.discussion-view-used { display: flex; justify-content: center; gap: var(--space-3); min-height: 18px; margin: 6px 0 0; color: var(--color-text-muted); font-size: var(--text-xs); }
@media (max-width: 760px) {
  .discussion-view-main { padding: 0 var(--space-3); }
  /* The title gets its own line. */
  .discussion-view-header { flex-wrap: wrap; gap: 0 var(--space-2); padding: var(--space-3) 0 var(--space-1); }
  .discussion-view-heading { display: contents; }
  .discussion-view-title { flex: 0 0 100%; }
  .discussion-view-meta { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
@media (max-width: 760px), (pointer: coarse) {
  .discussion-view-action { min-height: 36px; }
}
</style>
