// One pipeline task: load it, act on its gates, follow its runs live (SPEC §5).
import { computed, reactive, ref, watch } from 'vue'
import { deleteJson, getJson, HttpError, postJson } from '@/lib/http'
import { useServerEvents } from '@/composables/useServerEvents'
import { NEEDS_YOU } from '@/lib/format'
import type { RunEvent, RunStage, Task, TaskChange, TaskDetail, TaskSpec, TaskState } from '@shared/types'

export type StageStatus = 'done' | 'current' | 'waiting' | 'failed'
export interface StageItem {
  id: 'spec' | 'build' | 'verify' | 'review' | 'merge'
  label: string
  status: StageStatus
  /** The current stage waits for the human. */
  needsYou: boolean
}

export type TaskAction = 'start' | 'spec' | 'answer' | 'retry' | 'merge' | 'delete' | 'message' | 'unlock' | 'follow-up' | 'pass-step'

/** The editable part of a spec (what the human sends back on the spec gate). */
export type SpecDraft = Omit<TaskSpec, 'updatedAt'>

const STAGES: { id: StageItem['id']; label: string }[] = [
  { id: 'spec', label: 'Spec' },
  { id: 'build', label: 'Build' },
  { id: 'verify', label: 'Verify' },
  { id: 'review', label: 'Review' },
  { id: 'merge', label: 'Merge' },
]

/** Index of the stage each state sits in; -1 = not started, 5 = all done. */
const STATE_STAGE: Record<Exclude<TaskState, 'failed'>, number> = {
  backlog: -1,
  speccing: 0,
  awaiting_spec_approval: 0,
  implementing: 1,
  blocked: 1,
  verifying: 2,
  awaiting_review: 3,
  ready_to_merge: 4,
  done: 5,
}
/** The repo's own steps run with the checks. */
const runStageIndex = (s: RunStage) => (s === 'spec' ? 0 : s === 'implement' ? 1 : 2)

export function stagesFor(task: TaskDetail): StageItem[] {
  const state = task.state
  const failed = state === 'failed'
  const at = state === 'failed'
    ? (task.runs[0] ? runStageIndex(task.runs[0].stage) : 1)
    : task.blockedStep ? 2 : STATE_STAGE[state]
  const needsYou = NEEDS_YOU.includes(task.state) && !failed
  return STAGES.map((s, i) => ({
    ...s,
    status: i < at ? 'done' : i > at ? 'waiting' : failed ? 'failed' : 'current',
    needsYou: i === at && needsYou,
  }))
}

export function useTask(id: () => number) {
  const task = ref<TaskDetail | null>(null)
  const loadError = ref<string | null>(null)
  const loading = ref(false)

  /** Which action is in flight, and the error of the last one that failed. */
  const busy = ref<TaskAction | null>(null)
  const actionError = ref<{ action: TaskAction; message: string } | null>(null)
  /** Local repo without a PR: the server asks the human to merge by hand. */
  const mergeByHand = ref<string | null>(null)

  const stages = computed(() => (task.value ? stagesFor(task.value) : []))

  let loadSeq = 0
  async function load() {
    const seq = ++loadSeq
    const taskId = id()
    loading.value = !task.value
    try {
      const t = await getJson<TaskDetail>(`/tasks/${taskId}`)
      if (seq !== loadSeq) return
      task.value = t
      loadError.value = null
    } catch (e) {
      if (seq === loadSeq) loadError.value = (e as Error).message
    } finally {
      if (seq === loadSeq) loading.value = false
    }
  }

  async function act(action: TaskAction, fn: () => Promise<unknown>): Promise<boolean> {
    busy.value = action
    actionError.value = null
    try {
      await fn()
      await load()
      return true
    } catch (e) {
      actionError.value = { action, message: (e as Error).message }
      return false
    } finally {
      busy.value = null
    }
  }

  const base = () => `/tasks/${id()}`
  const start = () => act('start', () => postJson(`${base()}/start`))
  const approveSpec = (spec?: SpecDraft) => act('spec', () => postJson(`${base()}/spec`, { decision: 'approved', spec }))
  /** Type on the task: what it does depends on the state (see MessageEffect). */
  const send = (text: string, spec?: SpecDraft) => act('message', () => postJson(`${base()}/messages`, { text, spec }))
  const pickDraft = (n: number) => act('spec', () => postJson(`${base()}/spec/draft`, { n }))
  const unlock = (path: string) => act('unlock', () => postJson(`${base()}/unlock`, { path }))
  async function followUp(input: { text: string; picks: number[]; start: boolean }): Promise<Task | null> {
    busy.value = 'follow-up'
    actionError.value = null
    try {
      return await postJson<Task>(`${base()}/follow-up`, input)
    } catch (e) {
      actionError.value = { action: 'follow-up', message: (e as Error).message }
      return null
    } finally {
      busy.value = null
    }
  }
  const requestSpecChanges = (comment: string) =>
    act('spec', () => postJson(`${base()}/spec`, { decision: 'changes_requested', comment }))
  const answer = (text: string) => act('answer', () => postJson(`${base()}/answer`, { answer: text }))
  /** Let the task go on past a step of the repo's own that stopped it. */
  const passStep = () => act('pass-step', () => postJson(`${base()}/pass-step`))
  const retry = () => act('retry', () => postJson(`${base()}/retry`))
  const remove = () => act('delete', () => deleteJson(base()))

  async function merge(force = false) {
    busy.value = 'merge'
    actionError.value = null
    try {
      await postJson(`${base()}/merge`, force ? { force: true } : {})
      mergeByHand.value = null
      await load()
      return true
    } catch (e) {
      const message = (e as Error).message
      if (!force && e instanceof HttpError && e.status === 409 && task.value?.state === 'ready_to_merge' && !task.value.pr) {
        mergeByHand.value = message
      } else {
        actionError.value = { action: 'merge', message }
      }
      return false
    } finally {
      busy.value = null
    }
  }

  // ------------------------------------------------------------ run logs

  const logs = reactive(new Map<number, RunEvent[]>())
  const logErrors = reactive(new Map<number, string>())
  const openRuns = reactive(new Set<number>())

  async function loadLog(runId: number) {
    const have = logs.get(runId) ?? []
    const after = have.length ? have[have.length - 1].id : 0
    try {
      const more = await getJson<RunEvent[]>(`/runs/${runId}/events?after=${after}`)
      logErrors.delete(runId)
      append(runId, more)
    } catch (e) {
      logErrors.set(runId, (e as Error).message)
    }
  }

  function append(runId: number, events: RunEvent[]) {
    const list = logs.get(runId) ?? []
    let last = list.length ? list[list.length - 1].id : 0
    const add = events.filter((ev) => ev.id > last && ((last = ev.id), true))
    if (add.length || !logs.has(runId)) logs.set(runId, [...list, ...add])
  }

  function toggleRun(runId: number) {
    if (openRuns.has(runId)) return void openRuns.delete(runId)
    openRuns.add(runId)
    void loadLog(runId)
  }

  // ------------------------------------------------------------ timeline notes, activity, changed files

  /** What the agents said (text, errors, locked-path reverts), for the timeline. */
  const notes = ref<RunEvent[]>([])
  /** The latest thing the running agent did (a tool call) and when anything last happened, per run. */
  const activity = reactive(new Map<number, { text?: string; at: string }>())
  const changes = ref<TaskChange[]>([])

  async function loadNotes() {
    const taskId = id()
    const after = notes.value.at(-1)?.id ?? 0
    try {
      const more = await getJson<RunEvent[]>(`/tasks/${taskId}/notes?after=${after}`)
      if (taskId === id()) addNotes(more)
    } catch { /* the next event retries */ }
  }
  function addNotes(events: RunEvent[]) {
    let last = notes.value.at(-1)?.id ?? 0
    const add = events.filter((ev) => ev.id > last && ((last = ev.id), true))
    if (add.length) notes.value = [...notes.value, ...add]
  }

  let changesTimer: ReturnType<typeof setTimeout> | undefined
  function loadChangesSoon(ms = 800) {
    clearTimeout(changesTimer)
    changesTimer = setTimeout(async () => {
      const taskId = id()
      const list = await getJson<TaskChange[]>(`/tasks/${taskId}/changes`).catch(() => null)
      if (list && taskId === id()) changes.value = list
    }, ms)
  }

  // ------------------------------------------------------------ live updates

  useServerEvents((e) => {
    if (!('taskId' in e) || e.taskId !== id()) return
    if (e.type === 'task' || e.type === 'run') {
      void load()
      loadChangesSoon()
    } else if (e.type === 'run_log') {
      if (logs.has(e.runId)) append(e.runId, [e.event])
      activity.set(e.runId, { text: e.event.kind === 'tool' ? e.event.text : activity.get(e.runId)?.text, at: e.event.at })
      if (e.event.kind === 'tool') {
        loadChangesSoon(1500)
      } else if (e.event.kind === 'text' || e.event.kind === 'error' || e.event.kind === 'locked') void loadNotes()
    }
  })

  watch(id, () => {
    task.value = null
    loadError.value = null
    actionError.value = null
    mergeByHand.value = null
    logs.clear()
    logErrors.clear()
    openRuns.clear()
    notes.value = []
    activity.clear()
    changes.value = []
    void load()
    void loadNotes()
    loadChangesSoon(0)
  }, { immediate: true })

  return {
    task, loadError, loading, stages,
    busy, actionError, mergeByHand,
    load, start, approveSpec, requestSpecChanges, answer, passStep, retry, merge, remove, send, unlock, pickDraft, followUp,
    logs, logErrors, openRuns, toggleRun,
    notes, activity, changes,
  }
}
