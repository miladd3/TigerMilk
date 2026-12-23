// What the pages show about tasks. Nothing here changes one.
import { existsSync } from 'node:fs'
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import { classify } from '../repos/config.ts'
import { spec, originalSpec, draftInfos, specPage, lockedPaths, isLocked } from './spec.ts'
import { type TaskRow, type RunRow, toTask, toRun, taskRow } from './store.ts'
import type { Approval, Decision, Gate, MessageEffect, RunEvent, SentPrompt, TaskChange, TaskDetail, TaskListItem, TaskState, VerifyReport } from '../../shared/types.ts'

export function list(repoId?: number): TaskListItem[] {
  const rows = repoId
    ? db.all<TaskRow>('SELECT * FROM tasks WHERE repo_id = ? ORDER BY updated_at DESC', repoId)
    : db.all<TaskRow>('SELECT * FROM tasks ORDER BY updated_at DESC')
  const runs = new Map(db.all<RunRow>('SELECT * FROM runs WHERE id IN (SELECT MAX(id) FROM runs GROUP BY task_id)').map((r) => [r.task_id, r]))
  return rows.map((row) => {
    const r = runs.get(row.id)
    return { ...toTask(row), run: r && { stage: r.stage, status: r.status, startedAt: r.started_at } }
  })
}

export async function detail(id: number): Promise<TaskDetail> {
  const r = taskRow(id)
  const t = toTask(r)
  const repo = repos.byId(r.repo_id)
  // Approvals that came from a typed message show as that message in the timeline, with what it did.
  const approvals = db.all<{ gate: Gate; decision: Decision; comment: string | null; at: string; message_id: number | null }>(
    'SELECT gate, decision, comment, at, message_id FROM approvals WHERE task_id = ? ORDER BY id', id,
  ).map((a): Approval & { messageId?: number } => ({ gate: a.gate, decision: a.decision, comment: a.comment ?? undefined, at: a.at, messageId: a.message_id ?? undefined }))
  const v = db.get<{ report: string }>('SELECT report FROM verify_reports WHERE task_id = ?', id)
  const cfg = await repos.config(repo.path).catch(() => undefined)
  return {
    ...t, repo, spec: spec(id), originalSpec: originalSpec(id), specPage: specPage(id), specDrafts: draftInfos(id),
    specChatId: db.get<{ id: number }>('SELECT id FROM discussions WHERE task_id = ?', id)?.id, approvals,
    runs: db.all<RunRow>('SELECT * FROM runs WHERE task_id = ? ORDER BY id DESC', id).map(toRun),
    verify: v ? (JSON.parse(v.report) as VerifyReport) : undefined,
    feedback: JSON.parse(r.feedback),
    messages: db.all<{ id: number; text: string; effect: MessageEffect; at: string }>('SELECT id, text, effect, at FROM task_messages WHERE task_id = ? ORDER BY id', id),
    children: db.all<{ id: number; title: string; state: TaskState }>('SELECT id, title, state FROM tasks WHERE parent_id = ? ORDER BY id', id),
    previewable: !!cfg?.preview.command,
  }
}

/** What the agents said along the way (text, errors, locked-path reverts), for the task's timeline. */
export function notes(id: number, after = 0): RunEvent[] {
  taskRow(id)
  return db.all<{ id: number; run_id: number; at: string; kind: RunEvent['kind']; text: string }>(
    `SELECT e.* FROM run_events e JOIN runs r ON r.id = e.run_id
     WHERE r.task_id = ? AND e.id > ? AND e.kind IN ('text', 'error', 'locked') ORDER BY e.id LIMIT 2000`, id, after,
  ).map((e) => ({ id: e.id, runId: e.run_id, at: e.at, kind: e.kind, text: e.text }))
}

/** Files changed in the task's worktree so far, committed or not, with their class and lock. */
export async function changes(id: number): Promise<TaskChange[]> {
  const r = taskRow(id)
  if (!r.worktree || !existsSync(r.worktree)) return []
  const cfg = await repos.config(repos.byId(r.repo_id).path)
  const s = spec(id)
  const locks = lockedPaths(id)
  const human = new Map((s?.touchMap ?? []).filter((t) => t.classSource === 'human').map((t) => [t.path, t.class]))
  return (await git.worktreeChanges(r.worktree, r.base)).map((c) => ({
    ...c, class: human.get(c.path) ?? classify(c.path, cfg).class, locked: isLocked(c.path, locks),
  }))
}

/** The exact text each start or resume of a run sent to its agent. */
export function sentPrompts(runId: number): SentPrompt[] {
  return db.all<Omit<SentPrompt, 'resumed'> & { resumed: number }>('SELECT id, at, agent, model, system, prompt, answer, resumed FROM run_prompts WHERE run_id = ? ORDER BY id', runId)
    .map((x) => ({ ...x, resumed: !!x.resumed }))
}

export function runEvents(runId: number, after = 0): RunEvent[] {
  return db.all<{ id: number; run_id: number; at: string; kind: RunEvent['kind']; text: string }>(
    'SELECT * FROM run_events WHERE run_id = ? AND id > ? ORDER BY id LIMIT 1000', runId, after,
  ).map((e) => ({ id: e.id, runId: e.run_id, at: e.at, kind: e.kind, text: e.text }))
}
