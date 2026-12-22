// The buttons on a task: create, start, approve the spec, answer, retry, delete. Typing on it is in messages.ts.
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import * as preview from './preview.ts'
import * as connect from '../setup/connect.ts'
import { emit } from '../shared/events.ts'
import { HttpError } from '../repos/repos.ts'
import { detail } from './read.ts'
import { startRun, advance, beginBuild, cancel } from './runs.ts'
import { type Contract, type DraftRow, spec, saveSpec, keepDecisions, useDraft, validateSpec } from './spec.ts'
import { pinSetup, setupOf, afterCode } from './stages.ts'
import { type RunRow, toTask, taskRow, lastRun, expect, patchTask, setState, log, addFeedback, addApproval, exclusive } from './store.ts'
import type { Decision, RunStage, Task, TaskDetail, TaskState, VerifyReport } from '../../shared/types.ts'

export async function create(input: { repoId: number; title: string; body?: string; base?: string; start?: boolean; parentId?: number; discussionId?: number }): Promise<Task> {
  if (typeof input.title !== 'string' || !input.title.trim()) throw new HttpError(400, 'title is required')
  const repo = repos.byId(Number(input.repoId))
  const base = input.base?.trim() || repo.defaultBranch
  if (!(await git.tryResolve(repo.path, base))) throw new HttpError(400, `unknown base branch: ${base}`)
  const id = db.run('INSERT INTO tasks (repo_id, title, body, state, base, created_at, updated_at, parent_id, discussion_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    repo.id, input.title.trim().slice(0, 200), (input.body ?? '').trim(), 'backlog', base, db.now(), db.now(), input.parentId ?? null, input.discussionId ?? null)
  emit({ type: 'task', taskId: id })
  if (input.start) await start(id)
  return toTask(taskRow(id))
}

export async function start(id: number): Promise<Task> {
  const r = expect(id, ['backlog'])
  const repo = repos.byId(r.repo_id)
  await connect.refresh(repo, r.base)
  const { cfg } = await pinSetup(id)
  // The refresh takes a moment: a second click must not start it twice.
  expect(id, ['backlog'])
  if (cfg.skip.includes('spec')) {
    patchTask(id, { error: null })
    await beginBuild(id)
  } else {
    setState(id, 'speccing', { error: null })
    await startRun(id, 'spec')
  }
  return toTask(taskRow(id))
}

/**
 * The spec gate. `edited` is the spec as the human changed it on the page (goal, criteria, classes, locks);
 * it is saved first, so the build (or the next spec draft) starts from the human's version.
 */
export function specDecision(id: number, decision: Decision, comment?: string, edited?: unknown): Promise<Task> {
  return exclusive(id, () => specDecisionNow(id, decision, comment, edited))
}

export async function specDecisionNow(id: number, decision: Decision, comment?: string, edited?: unknown, messageId?: number): Promise<Task> {
  const r = expect(id, ['awaiting_spec_approval'])
  if (decision !== 'approved' && decision !== 'changes_requested') throw new HttpError(400, 'decision must be approved or changes_requested')
  if (decision === 'changes_requested' && !comment?.trim()) throw new HttpError(400, 'say what to change')
  if (edited !== undefined && edited !== null) {
    const cfg = await repos.config(repos.byId(r.repo_id).path)
    saveSpec(id, validateSpec(edited, cfg))
  }
  addApproval(id, 'spec_approval', decision, comment, messageId)
  if (decision === 'approved') {
    await beginBuild(id)
  } else {
    addFeedback(id, `Spec change requested: ${comment!.trim()}`)
    setState(id, 'speccing')
    await startRun(id, 'spec')
  }
  return toTask(taskRow(id))
}

/** Go back (or forward) to another draft at the spec gate. Locks set since then stay. */
export function pickDraft(id: number, n: number): Promise<TaskDetail> {
  return exclusive(id, async () => {
    expect(id, ['awaiting_spec_approval'])
    const d = db.get<DraftRow>('SELECT * FROM spec_drafts WHERE task_id = ? AND n = ?', id, n)
    if (!d) throw new HttpError(404, `draft ${n} not found`)
    const current: Contract = JSON.parse(d.current)
    useDraft(id, n, { ...current, touchMap: keepDecisions(id, current.touchMap) }, JSON.parse(d.original))
    emit({ type: 'task', taskId: id })
    return detail(id)
  })
}

export function answer(id: number, text: string): Promise<Task> {
  return exclusive(id, () => answerNow(id, text))
}

export async function answerNow(id: number, text: string): Promise<Task> {
  const from = expect(id, ['blocked']).blocked_step
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'answer is required')
  const q = taskRow(id).question
  addFeedback(id, `${from ? '' : 'You asked: '}${q}\nThe human answered: ${text.trim()}`)
  setState(id, 'implementing', { question: null, blocked_step: null })
  await startRun(id, 'implement')
  return toTask(taskRow(id))
}

/** One of the repo's own steps stopped the task, and the human lets it go on as it is. */
export function passStep(id: number): Promise<Task> {
  return exclusive(id, async () => {
    const stage = expect(id, ['blocked']).blocked_step
    if (!stage) throw new HttpError(409, 'the agent needs an answer to go on')
    patchTask(id, { question: null, blocked_step: null })
    log(lastRun(id)!.id, 'text', 'You let the task go on without a fix.')
    await advance(id, (await setupOf(id)).cfg, stage)
    return toTask(taskRow(id))
  })
}

/** Failed task: try the failed stage again with a fresh retry budget. */
export function retry(id: number): Promise<Task> {
  return exclusive(id, () => retryNow(id))
}

export async function retryNow(id: number): Promise<Task> {
  expect(id, ['failed'])
  const { cfg } = await pinSetup(id)
  const last = lastRun(id)?.stage ?? 'spec'
  // The pipeline may have changed since: a stage that is gone gives way to the one that comes now.
  const stage: RunStage = last === 'spec' ? (cfg.skip.includes('spec') ? 'implement' : 'spec')
    : last === 'implement' || afterCode(cfg).includes(last) ? last : afterCode(cfg)[0]
  const state: TaskState = stage === 'spec' ? 'speccing' : stage === 'implement' ? 'implementing' : 'verifying'
  setState(id, state, { error: null, attempts: 0 })
  await startRun(id, stage)
  return toTask(taskRow(id))
}

/** A merged task's follow-up: a new task that starts from this one's context and the review's leftovers. */
export async function followUp(id: number, input: { text?: string; picks?: number[]; start?: boolean }): Promise<Task> {
  const p = expect(id, ['done'])
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  const v = db.get<{ report: string }>('SELECT report FROM verify_reports WHERE task_id = ?', id)
  const issues = v ? ((JSON.parse(v.report) as VerifyReport).ai?.issues ?? []) : []
  const picked = (Array.isArray(input.picks) ? input.picks : []).map((i) => issues[Number(i)]).filter(Boolean)
  if (!text && !picked.length) throw new HttpError(400, 'say what to do next, or pick a leftover note')
  const firstLine = text.split('\n')[0]
  const title = firstLine
    ? (firstLine.length > 100 ? `${firstLine.slice(0, 97).replace(/\s+\S*$/, '')}…` : firstLine)
    : picked.length === 1 ? picked[0].text.slice(0, 100) : `Fix ${picked.length} notes from #${id}`
  const s = spec(id)
  const body = [
    text && text !== title ? text : '',
    picked.length ? `Leftover notes from the AI review of #${id}:\n${picked.map((i) => `- ${i.file}${i.line ? `:${i.line}` : ''}: ${i.text}`).join('\n')}` : '',
    `Follow-up to #${id} "${p.title}" (merged).${s ? ` Its goal was: ${s.goal}` : ''}`,
  ].filter(Boolean).join('\n\n')
  return create({ repoId: p.repo_id, title, body, start: input.start !== false, parentId: id })
}

export async function remove(id: number) {
  const r = taskRow(id)
  for (const run of db.all<RunRow>("SELECT * FROM runs WHERE task_id = ? AND status IN ('queued', 'running', 'waiting_limit')", id)) cancel(run)
  const repoPath = repos.byId(r.repo_id).path
  await preview.stopTask(id)
  if (r.worktree) await git.removeWorktree(repoPath, r.worktree)
  // The task's branch goes too, unless its work was merged (then it's history worth keeping).
  if (r.branch && r.state !== 'done') await git.deleteBranch(repoPath, r.branch)
  db.tx(() => {
    db.run('DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE task_id = ?)', id)
    db.run('DELETE FROM run_prompts WHERE run_id IN (SELECT id FROM runs WHERE task_id = ?)', id)
    db.run('DELETE FROM runs WHERE task_id = ?', id)
    db.run('DELETE FROM specs WHERE task_id = ?', id)
    db.run('DELETE FROM spec_drafts WHERE task_id = ?', id)
    db.run('DELETE FROM verify_reports WHERE task_id = ?', id)
    db.run('DELETE FROM approvals WHERE task_id = ?', id)
    db.run('DELETE FROM task_messages WHERE task_id = ?', id)
    db.run('DELETE FROM task_commits WHERE task_id = ?', id)
    db.run('UPDATE tasks SET parent_id = NULL WHERE parent_id = ?', id)
    db.run('DELETE FROM tasks WHERE id = ?', id)
  })
  emit({ type: 'task', taskId: id })
}
