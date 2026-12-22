<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppBar from '@/components/AppBar.vue'
import BaseButton from '@/components/BaseButton.vue'
import DiscussionComposer from '@/components/DiscussionComposer.vue'
import DiscussionPull from '@/components/DiscussionPull.vue'
import DiscussionStatus from '@/components/DiscussionStatus.vue'
import DiscussionThread from '@/components/DiscussionThread.vue'
import HandoffForm from '@/components/HandoffForm.vue'
import { useDiscussion } from '@/composables/useDiscussion'
import { STATE_LABEL, clock } from '@/lib/format'
import type { HandoffDraft } from '@shared/types'

const route = useRoute()
const router = useRouter()
const id = computed(() => Number(route.params.id))
const { discussion, loadError, busy, error, send, setModel, stop, resume, recheck, merge, openPull, makeTask, draft, remove } = useDiscussion(() => id.value)

const working = computed(() => discussion.value?.status === 'running')
const openPr = computed(() => discussion.value?.pr?.state === 'open')
/** Why Open PR can't be pressed now. */
const prBlocked = computed(() => {
  const d = discussion.value
  if (!d) return ''
  return d.prProblem ?? (!d.unpushed ? 'No code was changed in this discussion yet' : d.status === 'running' ? 'Wait for the agent, or stop it' : '')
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
              {{ discussion.repo.name }} · {{ discussion.agent }}
              <template v-if="discussion.changes.length"> · {{ discussion.changes.length }} file{{ discussion.changes.length === 1 ? '' : 's' }} changed</template>
            </p>
          </div>
          <div v-if="confirmDelete" class="discussion-view-delete">
            <span class="discussion-view-delete-ask">Delete it{{ discussion.unpushed ? ' and its code' : '' }}?</span>
            <BaseButton variant="danger" class="discussion-view-button" :disabled="busy" @click="onDelete">Yes</BaseButton>
            <BaseButton class="discussion-view-button" @click="confirmDelete = false">No</BaseButton>
          </div>
          <BaseButton v-else variant="ghost" class="discussion-view-button" @click="confirmDelete = true">Delete</BaseButton>
        </header>

        <p v-if="discussion.unpushed && discussion.prProblem" class="discussion-view-meta">No pull request from here: {{ discussion.prProblem }}</p>

        <DiscussionThread :discussion="discussion" @task="openForm('task', $event)" />

        <p v-if="discussion.status === 'waiting_limit'" class="discussion-view-limit" role="status">
          Paused for the plan limit until {{ clock(discussion.limitUntil ?? 0) }}. It goes on by itself.
        </p>
        <div v-if="discussion.status === 'interrupted'" class="discussion-view-interrupted">
          <span>The agent was interrupted.</span>
          <BaseButton class="discussion-view-button" :disabled="busy" @click="resume">Continue</BaseButton>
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
          <DiscussionComposer
            label="Message the agent"
            :placeholder="working ? 'Say something: the agent stops, reads it, and goes on' : 'Reply'"
            :rows="1"
            attach
            :busy="busy"
            :error="form ? null : error"
            @send="onSend"
          >
            <BaseButton v-if="working || discussion.status === 'waiting_limit'" class="discussion-view-button" :disabled="busy" @click="stop">Stop</BaseButton>
            <BaseButton v-if="!openPr" class="discussion-view-button" :disabled="!!prBlocked || busy" :title="prBlocked" @click="openForm('pr')">Open PR</BaseButton>
            <BaseButton class="discussion-view-button" :disabled="busy" @click="openForm('task')">Make a task</BaseButton>
          </DiscussionComposer>
          <DiscussionStatus :discussion="discussion" class="discussion-view-status" @pick="setModel" />
        </div>
      </template>
    </main>
  </div>
</template>

<style scoped>
.discussion-view { display: flex; flex-direction: column; min-height: 100dvh; }
.discussion-view-main { flex: 1; display: flex; flex-direction: column; gap: var(--space-4); width: min(792px, 100%); margin: 0 auto; padding: var(--space-6) var(--space-4) 0; }
.discussion-view-error { margin: 0; color: var(--color-important); }
.discussion-view-header { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3) var(--space-4); padding-bottom: var(--space-3); border-bottom: 1px solid var(--color-text); }
.discussion-view-heading { min-width: 0; }
.discussion-view-title { margin: 0; font-family: var(--font-name); font-size: 20px; line-height: 1.3; overflow-wrap: anywhere; }
.discussion-view-meta { margin: 2px 0 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.discussion-view-button { min-height: 36px; }
.discussion-view-limit { margin: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--color-warn); background: var(--color-warn-soft); font-weight: 600; }
.discussion-view-interrupted { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-3); }
.discussion-view-tasks { margin: 0; padding: 0; border: 1px solid var(--color-border); list-style: none; & li + li { border-top: 1px solid var(--color-border); } }
.discussion-view-task { display: flex; align-items: center; gap: var(--space-3); min-height: 40px; padding: var(--space-2) var(--space-3); color: var(--color-text); font-size: var(--text-sm); text-decoration: none; &:hover { background: var(--color-select-soft); } }
.discussion-view-task-title { flex: 1; min-width: 0; font-family: var(--font-name); font-weight: 600; overflow-wrap: anywhere; }
.discussion-view-task-state { flex: none; color: var(--color-text-muted); }
/* Always in reach at the bottom of the window. */
.discussion-view-composer { position: sticky; bottom: 0; margin-top: auto; padding: var(--space-2) 0 var(--space-3); background: var(--color-bg); }
.discussion-view-status { margin-top: var(--space-2); }
.discussion-view-delete { flex: none; display: flex; align-items: center; gap: var(--space-2); }
.discussion-view-delete-ask { font-size: var(--text-sm); }
@media (max-width: 760px) {
  .discussion-view-main { padding: var(--space-4) var(--space-3) 0; }
}
</style>
