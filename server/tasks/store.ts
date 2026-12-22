// Tasks and their runs in the database: read a row, change it, tell the browsers. Every other file here uses this.
import * as db from '../shared/db.ts'
import { emit } from '../shared/events.ts'
import { HttpError } from '../repos/repos.ts'
import type { Decision, Gate, ProviderName, Run, RunEvent, RunStage, Task, TaskState } from '../../shared/types.ts'

export interface TaskRow {
  id: number; repo_id: number; title: string; body: string; state: TaskState; base: string; branch: string | null
  worktree: string | null; limit_until: number | null; question: string | null; error: string | null; attempts: number
  pr_number: number | null; pr_url: string | null; review_key: string | null; feedback: string; created_at: string; updated_at: string
  parent_id: number | null; discussion_id: number | null; setup: string | null; blocked_step: RunStage | null
}

export interface RunRow {
  id: number; task_id: number; stage: RunStage; agent: ProviderName; status: Run['status']; session_id: string | null
  tokens: number; cost_usd: number; attempt: number; resume_at: number | null; error: string | null; started_at: string; finished_at: string | null
  no_agent: number | null
}

/** A stage as people read it: `step:lint` is "lint". */
export const stepName = (stage: RunStage) => stage.replace(/^step:/, '')

export const toTask = (r: TaskRow): Task => ({
  id: r.id, repoId: r.repo_id, title: r.title, body: r.body, state: r.state, base: r.base,
  branch: r.branch ?? undefined, worktree: r.worktree ?? undefined, limitUntil: r.limit_until && r.limit_until > Date.now() ? r.limit_until : undefined,
  question: r.question ?? undefined, blockedStep: r.blocked_step ? stepName(r.blocked_step) : undefined, error: r.error ?? undefined, attempts: r.attempts,
  pr: r.pr_number ? { number: r.pr_number, url: r.pr_url ?? '' } : undefined, reviewKey: r.review_key ?? undefined,
  parentId: r.parent_id ?? undefined, discussionId: r.discussion_id ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at,
})

function lastActivity(runId: number): Pick<Run, 'lastActivity' | 'lastActivityAt'> {
  const at = db.get<{ at: string }>('SELECT at FROM run_events WHERE run_id = ? ORDER BY id DESC LIMIT 1', runId)?.at
  const tool = db.get<{ text: string }>("SELECT text FROM run_events WHERE run_id = ? AND kind = 'tool' ORDER BY id DESC LIMIT 1", runId)?.text
  return { lastActivity: tool, lastActivityAt: at }
}

export const toRun = (r: RunRow): Run => ({
  id: r.id, taskId: r.task_id, stage: r.stage, agent: r.agent, status: r.status, sessionId: r.session_id ?? undefined,
  tokens: r.tokens, costUsd: r.cost_usd, attempt: r.attempt, resumeAt: r.resume_at ?? undefined, error: r.error ?? undefined,
  startedAt: r.started_at, finishedAt: r.finished_at ?? undefined, noAgent: r.no_agent ? true : undefined,
  ...(r.status === 'running' ? lastActivity(r.id) : {}),
})

export function taskRow(id: number): TaskRow {
  const r = db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', id)
  if (!r) throw new HttpError(404, `task ${id} not found`)
  return r
}

export function runRow(id: number): RunRow {
  return db.get<RunRow>('SELECT * FROM runs WHERE id = ?', id)!
}

export const lastRun = (id: number) => db.get<RunRow>('SELECT * FROM runs WHERE task_id = ? ORDER BY id DESC LIMIT 1', id)

/** The newest session of a stage, so a new run can continue the agent's own conversation. */
export function lastSession(id: number, stage: RunStage): string | undefined {
  return db.get<{ session_id: string }>('SELECT session_id FROM runs WHERE task_id = ? AND stage = ? AND session_id IS NOT NULL ORDER BY id DESC LIMIT 1', id, stage)?.session_id
}

export function expect(id: number, states: TaskState[]): TaskRow {
  const r = taskRow(id)
  if (!states.includes(r.state)) throw new HttpError(409, `task ${id} is ${r.state.replace(/_/g, ' ')}; this needs ${states.map((s) => s.replace(/_/g, ' ')).join(' or ')}`)
  return r
}

export function patchTask(id: number, patch: Partial<Omit<TaskRow, 'id'>>) {
  const keys = Object.keys(patch)
  if (keys.length === 0) return
  db.run(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => (patch as Record<string, string | number | null>)[k]), db.now(), id)
  emit({ type: 'task', taskId: id })
}

export function setState(id: number, state: TaskState, extra: Partial<Omit<TaskRow, 'id'>> = {}) {
  patchTask(id, { state, ...extra })
}

export function patchRun(id: number, patch: Partial<Omit<RunRow, 'id'>>) {
  const keys = Object.keys(patch)
  db.run(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    ...keys.map((k) => (patch as Record<string, string | number | null>)[k]), id)
  emit({ type: 'run', taskId: runRow(id).task_id, runId: id })
}

export function log(runId: number, kind: RunEvent['kind'], text: string) {
  const at = db.now()
  const t = text.length > 4000 ? text.slice(0, 4000) + '…' : text
  const id = db.run('INSERT INTO run_events (run_id, at, kind, text) VALUES (?, ?, ?, ?)', runId, at, kind, t)
  emit({ type: 'run_log', taskId: runRow(runId).task_id, runId, event: { id, runId, at, kind, text: t } })
}

export function addFeedback(id: number, text: string) {
  const list: string[] = JSON.parse(taskRow(id).feedback)
  list.push(text)
  patchTask(id, { feedback: JSON.stringify(list) })
}

export function peekFeedback(id: number): string[] {
  return JSON.parse(taskRow(id).feedback)
}

/** Drop feedback a run has used. Kept until the run succeeds, so a failed or switched run doesn't lose it. */
export function dropFeedback(id: number, used: number) {
  if (!used) return
  const list: string[] = JSON.parse(taskRow(id).feedback)
  patchTask(id, { feedback: JSON.stringify(list.slice(used)) })
}

export function addApproval(taskId: number, gate: Gate, decision: Decision, comment?: string, messageId?: number) {
  db.run('INSERT INTO approvals (task_id, gate, decision, comment, at, message_id) VALUES (?, ?, ?, ?, ?, ?)',
    taskId, gate, decision, comment?.trim() || null, db.now(), messageId ?? null)
}

/** One human action per task at a time (double clicks, two devices). */
const busy = new Set<number>()

export async function exclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id)) throw new HttpError(409, 'another action on this task is still running')
  busy.add(id)
  try {
    return await fn()
  } finally {
    busy.delete(id)
  }
}
