// The task as a conversation: what a typed message does depends on where the task is.
// Request changes on the review ends up here too.
import * as db from '../shared/db.ts'
import * as repos from '../repos/repos.ts'
import * as review from '../review/review.ts'
import { emit } from '../shared/events.ts'
import { HttpError } from '../repos/repos.ts'
import { specDecisionNow, answerNow, retryNow } from './actions.ts'
import { openPullRequest } from './merge.ts'
import { detail } from './read.ts'
import { startRun, steer, cancel } from './runs.ts'
import { spec, saveSpec, specText } from './spec.ts'
import { assertConfigOk } from './stages.ts'
import { type RunRow, taskRow, lastSession, expect, setState, addFeedback, exclusive } from './store.ts'
import type { MessageEffect, TaskDetail, TaskMessage, TaskState } from '../../shared/types.ts'

/**
 * The human typed on the task. What it does depends on where the task is: it steers the running stage,
 * asks for a new spec, answers the agent's question, sends the code back, or restarts a failed task.
 */
export function message(id: number, text: string, editedSpec?: unknown): Promise<TaskMessage> {
  return exclusive(id, () => messageNow(id, text, editedSpec))
}

/** `editedSpec`: at the spec gate, the human's edits so far go into the request for a new draft. */
async function messageNow(id: number, text: string, editedSpec?: unknown): Promise<TaskMessage> {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'type a message')
  const body = text.trim().slice(0, 8000)
  const r = taskRow(id)
  const EFFECT: Partial<Record<TaskState, MessageEffect>> = {
    speccing: 'steer', implementing: 'steer', verifying: 'code_changes', awaiting_spec_approval: 'spec_changes',
    blocked: 'answer', awaiting_review: 'code_changes', ready_to_merge: 'code_changes', failed: 'retry',
  }
  const effect = EFFECT[r.state]
  if (!effect) throw new HttpError(409, r.state === 'done' ? 'this task is merged: start a follow-up instead' : 'start the task first')
  if (effect === 'retry') await assertConfigOk(repos.byId(r.repo_id).path)
  const msgId = db.run('INSERT INTO task_messages (task_id, text, effect, at) VALUES (?, ?, ?, ?)', id, body, effect, db.now())
  try {
    if (r.state === 'speccing' || r.state === 'implementing') await steer(id, body)
    else if (r.state === 'awaiting_spec_approval') await specDecisionNow(id, 'changes_requested', body, editedSpec, msgId)
    else if (r.state === 'blocked') await answerNow(id, body)
    else if (r.state === 'failed') {
      addFeedback(id, `The human says: ${body}`)
      await retryNow(id)
    } else await codeChanges(id, body, msgId)
  } catch (e) {
    db.run('DELETE FROM task_messages WHERE id = ?', msgId)
    throw e
  }
  emit({ type: 'task', taskId: id })
  return db.get<TaskMessage>('SELECT id, text, effect, at FROM task_messages WHERE id = ?', msgId)!
}

/** Send the code back to the agent (from a message, or Request changes on the review). */
async function codeChanges(id: number, text: string, messageId?: number, fromReview = false) {
  const r = taskRow(id)
  if (fromReview) {
    // review.decide records the approval and marks the fixes sent once this worked.
    const fixes = review.openComments(r.review_key!)
    if (fixes.length) text = `${text}${text ? '\n' : ''}Fixes asked for on the review:\n${fixes.join('\n')}`
  } else if (r.state === 'verifying') {
    // The checks are for code the human already wants changed: stop them.
    for (const run of db.all<RunRow>("SELECT * FROM runs WHERE task_id = ? AND (stage = 'verify' OR stage LIKE 'step:%') AND status IN ('queued', 'running', 'waiting_limit')", id)) {
      cancel(run, 'stopped: the human asked for changes')
    }
  } else {
    if (r.review_key) {
      const fixes = review.openComments(r.review_key)
      if (fixes.length) text = `${text}\nFixes asked for on the review:\n${fixes.join('\n')}`
    }
    db.run('INSERT INTO approvals (task_id, review_key, gate, decision, comment, at, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, r.review_key, 'code_review', 'changes_requested', text, db.now(), messageId ?? null)
    if (r.review_key) db.run("UPDATE review_comments SET status = 'sent' WHERE review_key = ? AND status = 'open'", r.review_key)
  }
  addFeedback(id, `The human wants changes:\n${text}`)
  setState(id, 'implementing', { attempts: 0 })
  await startRun(id, 'implement', { resume: lastSession(id, 'implement'), note: 'resume-changes' })
}

/** Unlock a path ("Don't touch" off). If the agent is working or waiting on it, tell it. */
export function unlock(id: number, path: string): Promise<TaskDetail> {
  return exclusive(id, async () => {
    const s = spec(id)
    const item = s?.touchMap.find((t) => t.path === path && t.locked)
    if (!s || !item) throw new HttpError(404, `${path} is not locked`)
    item.locked = undefined
    saveSpec(id, s)
    const state = taskRow(id).state
    if (state === 'implementing' || state === 'blocked') await messageNow(id, `You may change ${path} now: the human unlocked it.`)
    emit({ type: 'task', taskId: id })
    return detail(id)
  })
}

// The code review gate (review.ts): approve opens the pull request, request changes goes to the agent.
review.setTaskContext((taskId) => specText(taskId))
review.setDecisionHandler((taskId, reviewKey, decision, comment) => exclusive(taskId, async () => {
  const r = expect(taskId, ['awaiting_review'])
  // An old tab can show a review of an earlier version: only the current review counts for the gate.
  if (r.review_key !== reviewKey) throw new HttpError(409, 'this review is out of date: the agent changed the code since. Open the current review from the task.')
  if (decision === 'approved') return openPullRequest(taskId)
  const notes = r.review_key
    ? db.all<{ file: string; symbol: string; messages: string }>('SELECT file, symbol, messages FROM ask_threads WHERE review_key = ?', r.review_key)
      .map((t) => `- ${t.symbol ? `${t.symbol} in ` : ''}${t.file}: ${JSON.parse(t.messages)[0]?.text ?? ''}`)
    : []
  await codeChanges(taskId, `${comment?.trim() ?? ''}${notes.length ? `${comment?.trim() ? '\n' : ''}Questions the reviewer asked while reviewing (context):\n${notes.join('\n')}` : ''}`, undefined, true)
}))
