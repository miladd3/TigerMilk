<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppBar from '@/components/AppBar.vue'
import BaseButton from '@/components/BaseButton.vue'
import StageStrip from '@/components/StageStrip.vue'
import TaskThread from '@/components/TaskThread.vue'
import SpecEditor from '@/components/SpecEditor.vue'
import SpecPage from '@/components/SpecPage.vue'
import SpecTalk from '@/components/SpecTalk.vue'
import TaskComposer from '@/components/TaskComposer.vue'
import ContinueCard from '@/components/ContinueCard.vue'
import TaskSide from '@/components/TaskSide.vue'
import { useTask, type SpecDraft, type TaskAction } from '@/composables/useTask'
import { useTimeline } from '@/composables/useTimeline'
import { STATE_LABEL, NEEDS_YOU, clock } from '@/lib/format'
import { specEdits } from '@/lib/spec'

const route = useRoute()
const router = useRouter()
const taskId = computed(() => Number(route.params.id))

const {
  task, loadError, loading, stages, busy, actionError, mergeByHand,
  start, approveSpec, passStep, retry, merge, remove, send, unlock, pickDraft, followUp,
  logs, logErrors, openRuns, toggleRun, notes, activity, changes,
} = useTask(() => taskId.value)
const timeline = useTimeline(task, notes)

const needsYou = computed(() => !!task.value && NEEDS_YOU.includes(task.value.state))
const lockedPaths = computed(() => (task.value?.spec?.touchMap ?? []).filter((t) => t.locked).map((t) => t.path))

// The spec draft at the spec gate: a copy the human edits; a new draft from the agent replaces it.
const draft = ref<SpecDraft | null>(null)
function resetDraft() {
  const s = task.value?.spec
  draft.value = s ? { goal: s.goal, criteria: [...s.criteria], touchMap: s.touchMap.map((t) => ({ ...t })) } : null
}
watch(() => [task.value?.id, task.value?.spec?.updatedAt, task.value?.state], resetDraft, { immediate: true })
const draftEdited = computed(() => !!draft.value && !!task.value?.spec && specEdits(task.value.spec, draft.value).length > 0)
/** The page explains the goal and the checklist: say so when the human's edits left it behind. */
const pageStale = computed(() => {
  const s = task.value?.spec
  if (!s || !draft.value) return false
  return !!task.value?.specPage && (task.value.specPage.stale || specEdits({ ...s, touchMap: [] }, { ...draft.value, touchMap: [] }).length > 0)
})
const refreshPage = () => onSend('Update the page to match my edits to the goal and the checklist. Change nothing else.', () => {})

const confirmDelete = ref(false)
watch(() => task.value?.state, () => { confirmDelete.value = false })

function errorFor(...actions: TaskAction[]): string | null {
  return actionError.value && actions.includes(actionError.value.action) ? actionError.value.message : null
}

async function onSend(text: string, done: () => void) {
  const spec = task.value?.state === 'awaiting_spec_approval' && draftEdited.value ? draft.value! : undefined
  if (await send(text, spec)) done()
}
async function onApprove() {
  if (draft.value) await approveSpec(draftEdited.value ? draft.value : undefined)
}
async function onFollowUp(input: { text: string; picks: number[]; start: boolean }) {
  const t = await followUp(input)
  if (t) router.push(`/tasks/${t.id}`)
}
async function doDelete() {
  if (await remove()) router.push('/')
}
</script>

<template>
  <div class="task-view">
    <AppBar :settings-to="task ? `/repos/${task.repo.id}/settings` : undefined" />

    <main class="task-view-main">
      <p v-if="loading" class="task-view-status">Loading task…</p>
      <p v-else-if="loadError && !task" class="task-view-status task-view-status--error">
        Could not load task #{{ taskId }}: {{ loadError }}
      </p>

      <template v-if="task">
        <header class="task-view-header">
          <h1 class="task-view-title">
            <span class="task-view-id">#{{ task.id }}</span>
            {{ task.title }}
          </h1>
          <div class="task-view-meta">
            <span
              class="task-view-state"
              :class="{
                'task-view-state--needs-you': needsYou && task.state !== 'failed',
                'task-view-state--failed': task.state === 'failed',
                'task-view-state--done': task.state === 'done',
              }"
            >{{ STATE_LABEL[task.state] }}</span>
            <span class="task-view-repo">{{ task.repo.name }}</span>
            <a v-if="task.pr" class="task-view-pr" :href="task.pr.url" target="_blank" rel="noopener">PR #{{ task.pr.number }}</a>
          </div>
          <StageStrip class="task-view-stages" :stages="stages" />
        </header>

        <div class="task-view-layout">
          <div class="task-view-thread">
            <TaskThread
              :items="timeline"
              :activity="activity"
              :open-runs="openRuns"
              :logs="logs"
              :log-errors="logErrors"
              :locked-paths="lockedPaths"
              :task="task"
              @toggle-run="toggleRun"
              @unlock="unlock"
            />

            <p v-if="task.limitUntil" class="task-view-limit" role="status">
              Paused for the plan limit until {{ clock(task.limitUntil) }}. It resumes by itself.
            </p>

            <!-- The gate: what the human can do now. -->
            <section v-if="task.state === 'backlog'" class="task-view-gate" aria-label="Start">
              <p class="task-view-gate-text">Not started. Start it and the agent writes a spec for you to check.</p>
              <div class="task-view-buttons">
                <BaseButton variant="primary" class="task-view-button" :disabled="!!busy" @click="start">Start</BaseButton>
              </div>
              <p v-if="errorFor('start')" class="task-view-error" role="alert">{{ errorFor('start') }}</p>
            </section>

            <template v-else-if="task.state === 'awaiting_spec_approval' && task.spec && draft">
              <SpecPage
                :page="task.specPage"
                :drafts="task.specDrafts"
                :title="task.title"
                :stale="pageStale"
                :disabled="!!busy"
                editable
                @pick="pickDraft"
                @refresh="refreshPage"
              />
              <SpecEditor v-model="draft" :spec="task.spec" :disabled="!!busy" @approve="onApprove" @reset="resetDraft" />
              <p v-if="errorFor('spec')" class="task-view-error" role="alert">{{ errorFor('spec') }}</p>
              <SpecTalk
                :task-id="task.id"
                :chat-id="task.specChatId ?? 0"
                :changing="!!busy"
                :change-error="errorFor('message')"
                can-change
                @change="onSend"
              />
            </template>

            <section v-else-if="task.state === 'blocked'" class="task-view-gate task-view-gate--ask" :aria-label="task.blockedStep ? 'A step needs you' : 'The agent has a question'">
              <span class="task-view-gate-label">{{ task.blockedStep ? `${task.blockedStep} stopped the task` : 'The agent asks' }}</span>
              <p class="task-view-question">{{ task.question || 'The agent stopped and needs input.' }}</p>
              <template v-if="task.blockedStep">
                <p class="task-view-gate-text">Say below what to do about it and the agent changes the code, or let the task go on as it is.</p>
                <div class="task-view-buttons">
                  <BaseButton class="task-view-button" :disabled="!!busy" @click="passStep">Go on without a fix</BaseButton>
                </div>
                <p v-if="errorFor('pass-step')" class="task-view-error" role="alert">{{ errorFor('pass-step') }}</p>
              </template>
            </section>

            <section v-else-if="task.state === 'awaiting_review'" class="task-view-gate task-view-gate--you" aria-label="Review the code">
              <p class="task-view-gate-text"><strong>Your turn: review the code.</strong> The checks passed. Read the important files, try it, then approve or ask for changes.</p>
              <div class="task-view-buttons">
                <RouterLink
                  v-if="task.reviewKey"
                  class="task-view-link-button task-view-link-button--primary"
                  :to="`/review?key=${encodeURIComponent(task.reviewKey)}`"
                >Open review</RouterLink>
                <span v-else class="task-view-gate-text">The review is being prepared.</span>
                <RouterLink v-if="task.previewable" class="task-view-link-button" :to="`/tasks/${task.id}/preview`">Preview</RouterLink>
              </div>
            </section>

            <section v-else-if="task.state === 'ready_to_merge'" class="task-view-gate task-view-gate--you" aria-label="Merge">
              <p class="task-view-gate-text">
                <strong>Approved.</strong>
                <template v-if="task.pr">
                  Merge <a class="task-view-pr" :href="task.pr.url" target="_blank" rel="noopener">PR #{{ task.pr.number }}</a> here or on GitHub.
                </template>
                <template v-else>Merge <code class="task-view-branch">{{ task.branch }}</code> into <code class="task-view-branch">{{ task.base }}</code>.</template>
              </p>
              <div class="task-view-buttons">
                <BaseButton variant="primary" class="task-view-button" :disabled="!!busy" @click="merge()">Merge</BaseButton>
              </div>
              <div v-if="mergeByHand" class="task-view-merge-hand" role="alert">
                <p class="task-view-gate-text">Factory could not merge this branch itself:</p>
                <p class="task-view-command">{{ mergeByHand }}</p>
                <div class="task-view-buttons">
                  <BaseButton class="task-view-button" :disabled="!!busy" @click="merge(true)">I merged it myself</BaseButton>
                </div>
              </div>
              <p v-if="errorFor('merge')" class="task-view-error" role="alert">{{ errorFor('merge') }}</p>
            </section>

            <section v-else-if="task.state === 'failed'" class="task-view-gate task-view-gate--failed" aria-label="Failed">
              <p class="task-view-failure">{{ task.error || 'The run failed without an error message.' }}</p>
              <div class="task-view-buttons">
                <BaseButton variant="primary" class="task-view-button" :disabled="!!busy" @click="retry">Retry as is</BaseButton>
                <span class="task-view-gate-text">or tell the agent what to do differently below.</span>
              </div>
              <p v-if="errorFor('retry')" class="task-view-error" role="alert">{{ errorFor('retry') }}</p>
            </section>

            <ContinueCard
              v-else-if="task.state === 'done'"
              :task="task"
              :busy="!!busy"
              :error="errorFor('follow-up')"
              @follow-up="onFollowUp"
            />

            <TaskComposer
              :state="task.state"
              :busy="!!busy"
              :error="errorFor('message', 'unlock')"
              @send="onSend"
            />

            <div v-if="task.state !== 'done'" class="task-view-delete">
              <BaseButton
                v-if="!confirmDelete"
                variant="ghost"
                class="task-view-button task-view-delete-button"
                :disabled="!!busy"
                @click="confirmDelete = true"
              >Delete task</BaseButton>
              <template v-else>
                <span class="task-view-delete-ask">Delete this task and its branch work?</span>
                <BaseButton variant="danger" class="task-view-button" :disabled="!!busy" @click="doDelete">Yes, delete</BaseButton>
                <BaseButton class="task-view-button" @click="confirmDelete = false">Cancel</BaseButton>
              </template>
              <p v-if="errorFor('delete')" class="task-view-error" role="alert">{{ errorFor('delete') }}</p>
            </div>
          </div>

          <TaskSide class="task-view-side" :task="task" :changes="changes" :busy="!!busy" @unlock="unlock" />
        </div>
      </template>
    </main>
  </div>
</template>

<style scoped>
.task-view { min-height: 100%; background: var(--color-bg); }
.task-view-main {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  max-width: 1200px;
  margin: 0 auto;
  padding: var(--space-6) var(--space-4);
  min-width: 0;
}
.task-view-status { margin: 0; color: var(--color-text-muted); }
.task-view-status--error { color: var(--color-important); }

.task-view-header { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.task-view-title { margin: 0; font-family: var(--font-name); font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
.task-view-id { color: var(--color-text-muted); font-weight: 400; }
.task-view-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); font-size: var(--text-sm); }
.task-view-state { padding: 2px var(--space-2); border: 1px solid var(--color-text); font-weight: 700; }
.task-view-state--needs-you { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-accent-text); }
.task-view-state--failed { border-color: var(--color-important); color: var(--color-important); background: var(--color-important-soft); }
.task-view-state--done { border-color: var(--color-ok); color: var(--color-ok); background: var(--color-ok-soft); }
.task-view-repo { color: var(--color-text-muted); }
.task-view-branch { font-family: var(--font-name); font-size: var(--text-sm); overflow-wrap: anywhere; }
.task-view-pr { color: var(--color-text); font-weight: 600; }

.task-view-layout { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: var(--space-6); align-items: start; }
.task-view-thread { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
.task-view-side { position: sticky; top: var(--space-4); }

.task-view-limit { margin: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--color-warn); background: var(--color-warn-soft); font-weight: 600; }

.task-view-gate {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}
.task-view-gate--you { border: 2px solid var(--color-text); }
.task-view-gate--ask { border: 2px solid var(--color-select); }
.task-view-gate--failed { border: 2px solid var(--color-important); }
.task-view-gate-label { font-family: var(--font-code); font-size: var(--text-xs); font-weight: 700; color: var(--color-select); }
.task-view-gate-text { margin: 0; overflow-wrap: anywhere; }
.task-view-question { margin: 0; font-size: var(--text-lg); white-space: pre-wrap; overflow-wrap: anywhere; }
.task-view-buttons { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.task-view-button { min-height: 36px; padding: 0 var(--space-4); font-size: var(--text-md); }
.task-view-link-button {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 var(--space-4);
  border: 1px solid var(--color-text);
  background: var(--color-surface);
  color: var(--color-text);
  font-weight: 600;
  text-decoration: none;
  &:hover { background: var(--color-select-soft); }
}
.task-view-link-button--primary {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-text);
  &:hover { background: color-mix(in srgb, var(--color-accent) 88%, black); }
}
.task-view-error, .task-view-failure { margin: 0; color: var(--color-important); white-space: pre-wrap; overflow-wrap: anywhere; }
.task-view-merge-hand { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-warn); background: var(--color-warn-soft); }
.task-view-command { margin: 0; font-family: var(--font-code); font-size: var(--text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.task-view-delete { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.task-view-delete-button { color: var(--color-important); padding: 0 var(--space-2); }
.task-view-delete-ask { font-size: var(--text-sm); flex-basis: 100%; }
.task-view-delete .task-view-error { flex-basis: 100%; }

@media (max-width: 960px) {
  .task-view-layout { grid-template-columns: minmax(0, 1fr); }
  .task-view-side { position: static; }
}
@media (max-width: 760px) {
  .task-view-main { padding: var(--space-4) var(--space-4) var(--space-6); gap: var(--space-3); }
  .task-view-title { font-size: var(--text-lg); }
  .task-view-gate { padding: var(--space-3); }
  .task-view-button, .task-view-link-button { min-height: 40px; }
}
</style>
