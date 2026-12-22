// Runs: start a stage, put it in the queue, and decide what comes next. Runs survive plan limits, errors and
// restarts (SPEC §8.2). What a stage does is in stage-*.ts.
import * as db from '../shared/db.ts'
import * as prompts from '../shared/prompts.ts'
import * as repos from '../repos/repos.ts'
import * as usage from '../agents/usage.ts'
import { env } from '../shared/env.ts'
import { emit, notify } from '../shared/events.ts'
import { schedule } from '../agents/queue.ts'
import { LimitError } from '../agents/types.ts'
import { callAgent } from './call-agent.ts'
import { toReview } from './merge.ts'
import { buildRequest, finishBuild } from './stage-build.ts'
import { runVerify, runOwnStep } from './stage-checks.ts'
import { specRequest, finishSpec } from './stage-spec.ts'
import { type Outcome, type Setup, setupOf, afterCode, providerFor, needsNoAgent } from './stages.ts'
import { type TaskRow, type RunRow, taskRow, runRow, lastSession, patchTask, setState, patchRun, log, addFeedback, peekFeedback, dropFeedback, stepName } from './store.ts'
import type { FactoryConfig, ProviderName, RunStage } from '../../shared/types.ts'

// ---------------------------------------------------------------- start

const aborts = new Map<number, AbortController>()

/** Why a resumed run is resumed, when it isn't a limit pause or a message (in memory; a restart falls back to resume-limit). */
type Note = 'resume-limit' | 'resume-message' | 'resume-changes'

const resumeNotes = new Map<number, Note>()

/**
 * Queue a stage run. `resume` continues an earlier session of the same agent (the agent keeps its memory
 * of the task); `note` tells it why it is resumed.
 */
export async function startRun(taskId: number, stage: RunStage, opts: { resume?: string; note?: Note } = {}) {
  const { cfg } = await setupOf(taskId)
  const agent = providerFor(cfg, stage)
  // A session only resumes on the agent that made it.
  const resume = opts.resume && lastAgentOf(opts.resume) === agent ? opts.resume : null
  const runId = db.run('INSERT INTO runs (task_id, stage, agent, status, session_id, attempt, started_at, no_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    taskId, stage, agent, 'queued', resume, 0, db.now(), needsNoAgent(cfg, stage) ? 1 : 0)
  if (resume && opts.note) resumeNotes.set(runId, opts.note)
  emit({ type: 'run', taskId, runId })
  enqueue(runId)
}

function lastAgentOf(session: string): ProviderName | undefined {
  return db.get<{ agent: ProviderName }>('SELECT agent FROM runs WHERE session_id = ? ORDER BY id DESC LIMIT 1', session)?.agent
}

/** Queue a run (new, retried or resumed). Its session id, if any, is resumed. */
function enqueue(runId: number) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  void setupOf(t.id).then((setup) => {
    const { cfg } = setup
    return schedule({
      priority: 'background', provider: r.agent, maxParallel: cfg.limits.max_parallel_runs,
      reserve: cfg.limits.reserve_for_review, noAgent: !!r.no_agent,
      start: () => execute(runId, setup),
    })
  }).catch((e) => {
    // Could not even queue it (repo gone, config unreadable): fail visibly instead of staying queued forever.
    console.error(`[run ${runId}]`, e)
    if (runRow(runId)?.status === 'queued') {
      patchRun(runId, { status: 'failed', error: (e as Error).message, finished_at: db.now() })
      setState(t.id, 'failed', { error: `could not start ${stepName(r.stage)}: ${(e as Error).message}` })
    }
  })
}

async function execute(runId: number, setup: Setup) {
  const { cfg } = setup
  const r = runRow(runId)
  if (r.status === 'cancelled') return
  const t = taskRow(r.task_id)
  const repo = repos.byId(t.repo_id)
  const resuming = !!r.session_id
  patchRun(runId, { status: 'running', resume_at: null })
  patchTask(t.id, { limit_until: null })
  log(runId, 'status', `${resuming ? 'Resuming' : 'Starting'} ${stepName(r.stage)}${r.no_agent ? '' : ` on ${r.agent}`}`)
  const abort = new AbortController()
  aborts.set(runId, abort)
  try {
    if (r.stage !== 'spec' && r.stage !== 'implement') {
      return await follow(runId, await (r.stage === 'verify' ? runVerify : runOwnStep)(runId, setup, abort.signal))
    }
    const feedback = peekFeedback(t.id)
    for (const f of feedback) log(runId, 'status', `Feedback for this run: ${f}`)
    const fb = feedback.length ? `Feedback to address:\n${feedback.map((f) => `- ${f.replace(/\n/g, '\n  ')}`).join('\n')}` : ''
    const req = r.stage === 'spec' ? specRequest(t, repo.path, setup, fb) : await buildRequest(r, t, repo.path, setup, fb)
    const note = resumeNotes.get(runId) ?? 'resume-limit'
    resumeNotes.delete(runId)
    const result = await callAgent<any>(r, cfg, abort.signal, {
      ...req, prompt: resuming ? `${prompts.text(setup.prompts, note)}\n\n${req.prompt}` : req.prompt,
    })
    if (steering.delete(runId)) {
      // A message arrived just as the agent finished: it continues with the message instead of moving on.
      patchRun(runId, { status: 'queued', tokens: r.tokens + result.tokens, cost_usd: r.cost_usd + result.costUsd, session_id: result.sessionId })
      resumeNotes.set(runId, 'resume-message')
      enqueue(runId)
      return
    }
    patchRun(runId, { status: 'done', tokens: r.tokens + result.tokens, cost_usd: r.cost_usd + result.costUsd, session_id: result.sessionId, finished_at: db.now() })
    dropFeedback(t.id, feedback.length)
    await follow(runId, r.stage === 'spec' ? finishSpec(t.id, result.data, cfg) : await finishBuild(t.id, runId, result.data, result.text))
  } catch (e) {
    if (runRow(runId).status === 'cancelled') return
    if (steering.delete(runId)) {
      // Stopped by a message: resume the same session with the message as feedback.
      patchRun(runId, { status: 'queued' })
      resumeNotes.set(runId, 'resume-message')
      enqueue(runId)
      return
    }
    if (e instanceof LimitError) return onLimit(runId, e)
    await onError(runId, e as Error, cfg)
  } finally {
    aborts.delete(runId)
  }
}

// ---------------------------------------------------------------- what comes next

/** Do what a finished stage asks for. */
async function follow(runId: number, o: Outcome) {
  const r = runRow(runId)
  const id = r.task_id
  if (o.then === 'wait') return
  if (o.then === 'again') return startRun(id, 'implement', { resume: r.session_id ?? undefined, note: 'resume-changes' })
  const { cfg } = await setupOf(id)
  if (o.then === 'fix') return sendBack(id, cfg, o.what, o.why)
  await advance(id, cfg, r.stage)
}

/** Start what comes after a finished stage; after the last one the human reviews. */
export async function advance(id: number, cfg: FactoryConfig, done: RunStage) {
  if (done === 'spec') return beginBuild(id)
  const order = afterCode(cfg)
  const next = done === 'implement' ? order[0] : order[order.indexOf(done) + 1]
  if (!next) return toReview(id, cfg)
  setState(id, 'verifying')
  await startRun(id, next)
}

export async function beginBuild(id: number) {
  setState(id, 'implementing')
  await startRun(id, 'implement')
}

/** A check or a step found something to fix: the code goes back to the agent, up to max_retries times. */
async function sendBack(id: number, cfg: FactoryConfig, what: string, why: string) {
  const t = taskRow(id)
  const attempts = t.attempts + 1
  if (attempts > cfg.limits.max_retries) {
    setState(id, 'failed', { attempts, error: `${what} failed ${attempts} times. ${why.split('\n')[0]}` })
    notify('Task failed', `#${id} ${t.title}: ${what.toLowerCase()} kept failing`, id)
    return
  }
  addFeedback(id, why)
  setState(id, 'implementing', { attempts })
  // A fresh implement run with the failure as feedback; the worktree keeps the previous attempt's commits.
  await startRun(id, 'implement')
}

// ---------------------------------------------------------------- stopped by the human

/** Runs interrupted by a message: they resume their own session with the message as feedback. */
const steering = new Set<number>()

export async function steer(id: number, text: string) {
  addFeedback(id, `The human sent you a message while you were working:\n${text}`)
  const run = db.get<RunRow>("SELECT * FROM runs WHERE task_id = ? AND status IN ('queued', 'running', 'waiting_limit') ORDER BY id DESC LIMIT 1", id)
  if (!run) {
    // Between two stages: run the stage again with the message.
    const t = taskRow(id)
    await startRun(id, t.state === 'speccing' ? 'spec' : 'implement', { resume: lastSession(id, t.state === 'speccing' ? 'spec' : 'implement') })
    return
  }
  // A queued or paused run gets the message when it starts. A running one is stopped and resumed with it.
  if (run.status === 'running' && aborts.has(run.id)) {
    steering.add(run.id)
    log(run.id, 'status', 'Stopped by your message; continuing with it')
    aborts.get(run.id)!.abort()
  }
}

/** Stop a run for good. */
export function cancel(run: RunRow, why?: string) {
  patchRun(run.id, { status: 'cancelled', finished_at: db.now(), ...(why ? { error: why } : {}) })
  aborts.get(run.id)?.abort()
}

// ---------------------------------------------------------------- limits, errors, restarts

async function onLimit(runId: number, e: LimitError) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  if (e.sessionId) db.run('UPDATE runs SET session_id = ? WHERE id = ?', e.sessionId, runId)
  const until = usage.pause(r.agent, e.resetAt)
  log(runId, 'status', `${e.message}. Paused until ${new Date(until).toISOString()}.`)
  patchRun(runId, { status: 'waiting_limit', resume_at: until })
  patchTask(t.id, { limit_until: until })
  notify('Paused for plan limit', `#${t.id} ${t.title}: ${stepName(r.stage)} paused until ${new Date(until).toLocaleString()}`, t.id)
  scheduleResume(runId, until)
}

const resumeTimers = new Map<number, ReturnType<typeof setTimeout>>()

function scheduleResume(runId: number, at: number) {
  clearTimeout(resumeTimers.get(runId))
  // setTimeout can't wait longer than ~24.8 days; re-arm in steps.
  const wait = Math.min(Math.max(0, at - Date.now()), 2 ** 31 - 1)
  resumeTimers.set(runId, setTimeout(() => {
    resumeTimers.delete(runId)
    const r = runRow(runId)
    if (!r || r.status !== 'waiting_limit') return
    if (Date.now() < at) return scheduleResume(runId, at)
    const t = taskRow(r.task_id)
    notify('Resumed', `#${t.id} ${t.title}: ${stepName(r.stage)} continues on ${r.agent}`, t.id)
    patchRun(runId, { status: 'queued' })
    enqueue(runId)
  }, wait))
}

async function onError(runId: number, e: Error, cfg: FactoryConfig) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  log(runId, 'error', e.message)
  const attempt = r.attempt + 1
  // The CLI no longer knows the session (deleted, other machine): retry with a fresh one.
  if (r.session_id && /no rollout found|no conversation found|session.*not found|could not find session/i.test(e.message)) {
    db.run('UPDATE runs SET session_id = NULL WHERE id = ?', runId)
    log(runId, 'status', 'The agent session is gone; the retry starts a new one')
  }
  if (attempt <= cfg.limits.max_retries) {
    // Real error: back off, then retry the same run (and session). No retry storms.
    const wait = env.retryBaseMs * 2 ** (attempt - 1)
    patchRun(runId, { status: 'queued', attempt, error: e.message })
    log(runId, 'status', `Retry ${attempt} of ${cfg.limits.max_retries} in ${Math.round(wait / 1000)}s`)
    setTimeout(() => runRow(runId)?.status === 'queued' && enqueue(runId), wait)
    return
  }
  patchRun(runId, { status: 'failed', attempt, error: e.message, finished_at: db.now() })
  setState(t.id, 'failed', { error: `${stepName(r.stage)} failed: ${e.message}` })
  notify('Task failed', `#${t.id} ${t.title}: ${e.message}`, t.id)
}

/** After a restart: re-queue runs that were running or queued, and re-arm limit timers. */
export function recover() {
  for (const r of db.all<RunRow>("SELECT * FROM runs WHERE status IN ('queued', 'running', 'waiting_limit')")) {
    if (r.status === 'waiting_limit' && r.resume_at) scheduleResume(r.id, r.resume_at)
    else {
      patchRun(r.id, { status: 'queued' })
      enqueue(r.id)
    }
  }
  // A crash between two stages leaves an AI stage with no run: make it visible and retryable.
  for (const t of db.all<TaskRow>("SELECT * FROM tasks WHERE state IN ('speccing', 'implementing', 'verifying')")) {
    const active = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE task_id = ? AND status IN ('queued', 'running', 'waiting_limit')", t.id)
    if (!active?.n) setState(t.id, 'failed', { error: 'Factory stopped between two stages. Retry continues from here.' })
  }
}
