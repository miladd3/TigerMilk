<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useReview, useFileView } from '@/composables/useReview'
import { useAsk } from '@/composables/useAsk'
import { useExplain, type ExplainKind } from '@/composables/useExplain'
import { useFlows } from '@/composables/useFlows'
import { useComments, type FixTarget } from '@/composables/useComments'
import { getJson } from '@/lib/http'
import ReviewHeader from '@/components/ReviewHeader.vue'
import FileList from '@/components/FileList.vue'
import FileHeader from '@/components/FileHeader.vue'
import FlowPanel from '@/components/FlowPanel.vue'
import AskPanel from '@/components/AskPanel.vue'
import CodeView from '@/components/CodeView.vue'
import AgentPrompts from '@/components/AgentPrompts.vue'
import FileWhy from '@/components/FileWhy.vue'
import TabBar from '@/components/TabBar.vue'
import type { AskTarget, Decision, FlowStep, ReviewComment, TaskDetail } from '@shared/types'

const route = useRoute()
const router = useRouter()
const { review, error, loading, important, boring, required, reviewedCount, canApprove, checking, waitingForAi, open, update, decide, retryAi, learn } = useReview()
const key = () => review.value?.key
const fileView = useFileView(key)
const ask = useAsk(key)
const explain = useExplain(key, learn)
const flows = useFlows(key)
const fixes = useComments(key)
/** Asking for a fix: where it points (a line, a change, or what an Ask thread is about). */
const fix = ref<FixTarget | null>(null)
const previewable = ref(false)

const codeView = ref<InstanceType<typeof CodeView>>()
const selectedPath = computed(() => (route.query.file as string | undefined) ?? important.value[0]?.path ?? review.value?.files[0]?.path)
const selected = computed(() => review.value?.files.find((f) => f.path === selectedPath.value))
/** The file whose code is on screen: the selected one, once its code has loaded. */
const shownFile = computed(() => review.value?.files.find((f) => f.path === fileView.view.value?.path))
let pendingLine: number | null = null

/** What the review's AI passes are still writing about the open file. Notes are only written for important files. */
const writing = computed(() => {
  const overview = review.value?.aiStatus === 'pending'
  return { why: overview, notes: overview || (review.value?.notesStatus === 'pending' && selected.value?.class === 'important') }
})
const byKind = <T>(get: (kind: ExplainKind, path: string) => T) => computed(() => {
  const path = selected.value?.path ?? ''
  return { why: get('why', path), notes: get('notes', path) }
})
const explaining = byKind(explain.isBusy)
const explainError = byKind(explain.errorOf)

// Phone layout: the sidebar is a drawer and Ask is a bottom sheet.
const drawerOpen = ref(false)
const notesOpen = ref(false)
const sheetOpen = computed(() => !!ask.active.value || !!fix.value || notesOpen.value)

function closeAsk() {
  ask.active.value = null
}

function dismissSheet() {
  ask.active.value = null
  fix.value = null
  notesOpen.value = false
}

function askChange(blocks: string[], title: string) {
  fix.value = null
  ask.focus({ file: fileView.view.value!.path, symbol: title, blocks })
}
function askFile(file: string) {
  fix.value = null
  ask.focus({ file, symbol: '' })
}
function fixLine(line: number, title?: string) {
  fix.value = { file: fileView.view.value!.path, line, symbol: title, source: 'line' }
}
/** From an Ask thread. The first line of its change is known while its file is open. */
function fixFrom(about: AskTarget) {
  const f = fileView.view.value
  const block = f?.path === about.file ? f.blocks.find((b) => b.id === about.blocks?.[0]) : undefined
  fix.value = { file: about.file, line: block && Math.min(block.startLine, f!.content.split('\n').length), symbol: about.symbol || undefined, source: 'ask' }
}
async function addFix(text: string) {
  if (fix.value && (await fixes.add(fix.value, text))) fix.value = null
}
function gotoFix(c: ReviewComment) {
  fix.value = null
  ask.active.value = null
  notesOpen.value = false
  select(c.file, c.line)
}
const currentLineNotes = computed(() => fixes.lineNotes(fileView.view.value?.path))

const tab = computed({
  get: () => (route.query.tab === 'flow' ? 'flow' : 'files'),
  set: (t: string) => router.replace({ query: { ...route.query, tab: t === 'files' ? undefined : t } }),
})
const tabs = computed(() => [
  { id: 'files', label: 'Files', count: review.value?.files.length },
  { id: 'flow', label: 'Flow', count: flows.flows.value.length },
])

function select(path: string, line?: number) {
  drawerOpen.value = false
  pendingLine = line ?? null
  if (path === selectedPath.value && line) return void codeView.value?.revealLine(line)
  router.replace({ query: { ...route.query, file: path } })
}

watch(selectedPath, (p) => p && fileView.load(p), { immediate: true })
watch(() => fileView.view.value, async () => {
  if (pendingLine == null) return
  await nextTick()
  codeView.value?.revealLine(pendingLine)
  pendingLine = null
})

onMounted(async () => {
  const q = route.query as Record<string, string>
  await open(q.key ? { key: q.key } : q.pr ? { repo: q.repo, pr: Number(q.pr) } : { repo: q.repo, base: q.base, head: q.head })
  if (review.value) {
    if (selectedPath.value) fileView.load(selectedPath.value)
    ask.load()
    flows.load()
    fixes.load()
    if (review.value.taskId) {
      getJson<TaskDetail>(`/tasks/${review.value.taskId}`).then((t) => (previewable.value = t.previewable)).catch(() => {})
    }
  }
})

const decideError = ref<string | null>(null)
async function onDecide(decision: Decision, comment?: string) {
  decideError.value = null
  try {
    await decide(decision, comment)
    void fixes.load()
    // A task's review hands back to the pipeline: show the task next.
    if (review.value?.taskId) router.push(`/tasks/${review.value.taskId}`)
    else if (review.value?.discussionId) router.push(`/discussions/${review.value.discussionId}`)
  } catch (e) {
    decideError.value = (e as Error).message
  }
}

function gotoStep(s: FlowStep) {
  if (s.exists) select(s.file, s.line)
}

function toggleClass() {
  const f = selected.value!
  update({ path: f.path, override: f.class === 'important' ? 'boring' : 'important' })
}
</script>

<template>
  <div class="review-view">
    <p v-if="loading" class="review-view-status">Opening review — computing diff and indexing symbols…</p>
    <div v-else-if="error" class="review-view-status review-view-status--error">
      <p>{{ error }}</p>
      <RouterLink to="/">Back to the board</RouterLink>
    </div>

    <template v-else-if="review">
      <ReviewHeader
        class="review-view-header"
        :review="review"
        :reviewed-count="reviewedCount"
        :required-count="required.length"
        :can-approve="canApprove"
        :waiting-for-ai="waitingForAi"
        :error="decideError"
        :open-fixes="fixes.open.value.length"
        :previewable="previewable"
        @decide="onDecide"
        @retry="retryAi"
      />

      <AgentPrompts v-if="review.prompts.length" :review="review" @select="select" />

      <div class="review-view-mobilebar">
        <button class="review-view-mobilebar-files" type="button" @click="drawerOpen = true">
          <span class="review-view-mobilebar-icon" aria-hidden="true">☰</span>
          <span class="review-view-mobilebar-name">{{ selectedPath?.split('/').pop() ?? 'Files' }}</span>
        </button>
        <button class="review-view-mobilebar-notes" type="button" @click="notesOpen = true">
          Notes {{ ask.threads.value.length }}<template v-if="fixes.open.value.length"> · {{ fixes.open.value.length }} fix{{ fixes.open.value.length === 1 ? '' : 'es' }}</template>
        </button>
      </div>

      <div
        class="review-view-body"
        :class="{ 'review-view-body--drawer': drawerOpen, 'review-view-body--sheet': sheetOpen }"
      >
        <button
          class="review-view-scrim"
          type="button"
          aria-label="Close"
          tabindex="-1"
          @click="drawerOpen ? (drawerOpen = false) : dismissSheet()"
        />
        <aside class="review-view-sidebar">
          <TabBar v-model="tab" class="review-view-tabs" :tabs="tabs" />
          <FileList
            v-if="tab === 'files'"
            :important="important"
            :boring="boring"
            :boring-summary="review.overview?.boringSummary"
            :checking="checking"
            :active-path="selectedPath"
            @select="select"
          />
          <FlowPanel
            v-else
            :flows="flows.flows.value"
            :tracing="flows.tracing.value"
            :error="flows.error.value"
            @trace="flows.trace"
            @goto="gotoStep"
          />
        </aside>

        <main class="review-view-main">
          <!-- The key gives each file its own checkbox: a shared one stays ticked for the next file until the server answers. -->
          <FileHeader
            v-if="selected"
            :key="selected.path"
            :file="selected"
            @toggle-class="toggleClass"
            @toggle-reviewed="update({ path: selected.path, reviewed: !selected.reviewed })"
          />
          <FileWhy
            v-if="selected"
            :file="selected"
            :pending="writing"
            :busy="explaining"
            :error="explainError"
            :prompts="review.prompts"
            :prompt-source="review.promptSource"
            @explain="(kind) => explain.explain(kind, selected!.path)"
            @reveal="(line) => codeView?.revealLine(line)"
            @ask="askFile(selected.path)"
          />
          <div v-else-if="selectedPath" class="review-view-unchanged">
            <code>{{ selectedPath }}</code> isn't changed by this branch. It's shown for context.
          </div>
          <p v-if="fileView.error.value" class="review-view-status review-view-status--error">{{ fileView.error.value }}</p>
          <p v-if="fileView.view.value?.binary" class="review-view-unchanged review-view-binary">Binary file, not shown.</p>
          <CodeView
            v-else-if="fileView.view.value"
            ref="codeView"
            class="review-view-code"
            :file="fileView.view.value"
            :notes="shownFile?.notes"
            :pending="writing.notes"
            :file-ask="shownFile?.ask"
            :prompts="review.prompts"
            :prompt-source="review.promptSource"
            :line-notes="currentLineNotes"
            @ask="askChange"
            @fix="fixLine"
          />
        </main>

        <AskPanel
          class="review-view-ask"
          :active="ask.active.value"
          :thread="ask.thread.value"
          :threads="ask.threads.value"
          :sending="ask.sending.value"
          :pending-question="ask.pendingQuestion.value"
          :send-error="ask.sendError.value"
          :focus-request="ask.focusRequest.value"
          :open-file="selectedPath"
          :fix="fix"
          :comments="fixes.comments.value"
          :fix-saving="fixes.saving.value"
          :fix-error="fixes.error.value"
          :can-send-fixes="!!(review.taskId || review.discussionId)"
          @send="ask.send"
          @focus="ask.focus"
          @close="notesOpen ? closeAsk() : dismissSheet()"
          @dismiss="dismissSheet"
          @add-fix="addFix"
          @remove-fix="fixes.remove"
          @goto-fix="gotoFix"
          @fix-from="fixFrom"
          @close-fix="fix = null; if (!ask.active.value && !notesOpen) dismissSheet()"
          @send-fixes="onDecide('changes_requested')"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.review-view { display: flex; flex-direction: column; height: 100%; height: 100dvh; }
.review-view-status { padding: var(--space-6); color: var(--color-text-muted); }
.review-view-status--error { color: var(--color-important); }
.review-view-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr) 360px;
}
.review-view-sidebar {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-3) var(--space-2);
  border-right: 1px solid var(--color-border);
  overflow-y: auto;
}
.review-view-tabs { margin: 0 var(--space-1); }
.review-view-main { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.review-view-code { flex: 1; }
.review-view-unchanged {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
.review-view-ask { border-left: 1px solid var(--color-border); }

.review-view-mobilebar,
.review-view-scrim { display: none; }
.review-view-ask :deep(.ask-panel-dismiss) { display: none; }

@media (max-width: 1100px) and (min-width: 761px) {
  .review-view-body { grid-template-columns: 240px minmax(0, 1fr); }
  .review-view-ask { grid-column: 1 / -1; height: 360px; border-left: none; border-top: 1px solid var(--color-border); }
}

/* Phones: code takes the screen; files slide in from the left, Ask slides up from the bottom. */
@media (max-width: 760px) {
  .review-view-mobilebar {
    display: flex;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface);
  }
  .review-view-mobilebar-files,
  .review-view-mobilebar-notes {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 36px;
    padding: 0 var(--space-3);
    border: 1px solid var(--color-text);
    background: var(--color-surface);
    font-size: var(--text-sm);
    cursor: pointer;
  }
  .review-view-mobilebar-files { min-width: 0; }
  .review-view-mobilebar-name { font-family: var(--font-name); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* The page scrolls like a normal phone page; the files/notes bar sticks to the top. */
  .review-view { height: auto; min-height: 100dvh; }
  .review-view-mobilebar { position: sticky; top: 0; z-index: 1; }
  .review-view-body { display: block; }
  .review-view-code { height: auto; }
  .review-view-code :deep(.code-view-editor),
  .review-view-code :deep(.cm-editor) { height: auto; }

  .review-view-sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 3;
    width: min(320px, 86vw);
    background: var(--color-surface);
    transform: translateX(-100%);
    transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .review-view-body--drawer .review-view-sidebar { transform: none; }

  .review-view-ask {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 3;
    height: 78dvh;
    border-left: none;
    border-top: 2px solid var(--color-select);
    transform: translateY(100%);
    transition: transform 0.24s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .review-view-body--sheet .review-view-ask { transform: none; }
  .review-view-ask :deep(.ask-panel-dismiss) { display: inline-flex; }

  .review-view-scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 2;
    border: none;
    background: var(--color-scrim);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s;
  }
  .review-view-body--drawer .review-view-scrim,
  .review-view-body--sheet .review-view-scrim { opacity: 1; pointer-events: auto; }
}
</style>
