// The pipeline (SPEC §5): task states, AI stage runs, gates, PRs and merge.
// Runs go through the queue as background work and survive limit pauses and server restarts (SPEC §8.2).
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { matchesGlob, resolve } from 'node:path'
import * as db from './db.ts'
import * as git from './git.ts'
import * as prompts from './prompts.ts'
import * as repos from './repos.ts'
import * as review from './review.ts'
import * as usage from './usage.ts'
import * as preview from './preview.ts'
import * as connect from './connect.ts'
import { env } from './env.ts'
import { emit, notify } from './events.ts'
import { HttpError } from './repos.ts'
import { classify } from './config.ts'
import { schedule } from './queue.ts'
import { safeEnv } from './childenv.ts'
import { providers } from './agents/index.ts'
import { defaultModel, modelOf } from './agents/model.ts'
import { LimitError, type AgentRequest, type AgentResult } from './agents/types.ts'
import { SPEC_SCHEMA, cleanPage, draftText, pageForBuild } from './spec.ts'
import { host as defaultHost, type GitHost } from './github.ts'
import type {
  Approval, Decision, FactoryConfig, FileClass, Gate, MessageEffect, PipelineStep, ProviderName, Run, RunEvent, RunStage, SentPrompt, SpecDraftInfo, SpecFormat, SpecPage, Task, TaskChange,
  TaskDetail, TaskMessage, TaskSpec, TaskState, TouchItem, VerifyReport, VerifyResult,
} from '../shared/types.ts'

let gitHost: GitHost = defaultHost
/** Tests swap in a host pointed at the fake GitHub. */
export function setGitHost(h: GitHost) {
  gitHost = h
}

// ---------------------------------------------------------------- rows

interface TaskRow {
  id: number; repo_id: number; title: string; body: string; state: TaskState; base: string; branch: string | null
  worktree: string | null; limit_until: number | null; question: string | null; error: string | null; attempts: number
  pr_number: number | null; pr_url: string | null; review_key: string | null; feedback: string; created_at: string; updated_at: string
  parent_id: number | null; discussion_id: number | null; setup: string | null; blocked_step: RunStage | null
}
interface RunRow {
  id: number; task_id: number; stage: RunStage; agent: ProviderName; status: Run['status']; session_id: string | null
  tokens: number; cost_usd: number; attempt: number; resume_at: number | null; error: string | null; started_at: string; finished_at: string | null
  no_agent: number | null
}

const toTask = (r: TaskRow): Task => ({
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

const toRun = (r: RunRow): Run => ({
  id: r.id, taskId: r.task_id, stage: r.stage, agent: r.agent, status: r.status, sessionId: r.session_id ?? undefined,
  tokens: r.tokens, costUsd: r.cost_usd, attempt: r.attempt, resumeAt: r.resume_at ?? undefined, error: r.error ?? undefined,
  startedAt: r.started_at, finishedAt: r.finished_at ?? undefined, noAgent: r.no_agent ? true : undefined,
  ...(r.status === 'running' ? lastActivity(r.id) : {}),
})

function taskRow(id: number): TaskRow {
  const r = db.get<TaskRow>('SELECT * FROM tasks WHERE id = ?', id)
  if (!r) throw new HttpError(404, `task ${id} not found`)
  return r
}
function runRow(id: number): RunRow {
  return db.get<RunRow>('SELECT * FROM runs WHERE id = ?', id)!
}

function patchTask(id: number, patch: Partial<Omit<TaskRow, 'id'>>) {
  const keys = Object.keys(patch)
  if (keys.length === 0) return
  db.run(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => (patch as Record<string, string | number | null>)[k]), db.now(), id)
  emit({ type: 'task', taskId: id })
}
function setState(id: number, state: TaskState, extra: Partial<Omit<TaskRow, 'id'>> = {}) {
  patchTask(id, { state, ...extra })
}
function patchRun(id: number, patch: Partial<Omit<RunRow, 'id'>>) {
  const keys = Object.keys(patch)
  db.run(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
    ...keys.map((k) => (patch as Record<string, string | number | null>)[k]), id)
  emit({ type: 'run', taskId: runRow(id).task_id, runId: id })
}
function log(runId: number, kind: RunEvent['kind'], text: string) {
  const at = db.now()
  const t = text.length > 4000 ? text.slice(0, 4000) + '…' : text
  const id = db.run('INSERT INTO run_events (run_id, at, kind, text) VALUES (?, ?, ?, ?)', runId, at, kind, t)
  emit({ type: 'run_log', taskId: runRow(runId).task_id, runId, event: { id, runId, at, kind, text: t } })
}

function addFeedback(id: number, text: string) {
  const list: string[] = JSON.parse(taskRow(id).feedback)
  list.push(text)
  patchTask(id, { feedback: JSON.stringify(list) })
}
function peekFeedback(id: number): string[] {
  return JSON.parse(taskRow(id).feedback)
}
/** Drop feedback a run has used. Kept until the run succeeds, so a failed or switched run doesn't lose it. */
function dropFeedback(id: number, used: number) {
  if (!used) return
  const list: string[] = JSON.parse(taskRow(id).feedback)
  patchTask(id, { feedback: JSON.stringify(list.slice(used)) })
}
const usedFeedback = new Map<number, number>()

/** One human action per task at a time (double clicks, two devices). */
const busy = new Set<number>()
async function exclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id)) throw new HttpError(409, 'another action on this task is still running')
  busy.add(id)
  try {
    return await fn()
  } finally {
    busy.delete(id)
  }
}

/** Refuse to start AI work on a factory.yaml with problems (e.g. verify commands silently ignored). */
export async function assertConfigOk(repoPath: string) {
  const doc = await repos.readConfig(repoPath)
  if (doc.problems.length) throw new HttpError(400, `fix factory.yaml first (Settings): ${doc.problems.join('; ')}`)
}

/** What a task keeps from its start on, so an edit to the pipeline doesn't change the rules halfway. */
const PINNED = ['agents', 'models', 'spec', 'steps', 'skip', 'gates', 'verify'] as const
interface Setup { cfg: FactoryConfig; prompts: prompts.PromptSet }

/** Take the repo's pipeline as it is now, at the start of a task and on Retry. */
async function pinSetup(id: number): Promise<Setup> {
  const path = repos.byId(taskRow(id).repo_id).path
  await assertConfigOk(path)
  const cfg = await repos.config(path)
  const set = prompts.read(path, cfg.steps).set
  db.run('UPDATE tasks SET setup = ? WHERE id = ?', JSON.stringify({ cfg: Object.fromEntries(PINNED.map((k) => [k, cfg[k]])), prompts: set }), id)
  return { cfg, prompts: set }
}

/** The pipeline a task runs on. Limits, importance and git are the repo's current ones. */
async function setupOf(id: number): Promise<Setup> {
  const t = taskRow(id)
  const path = repos.byId(t.repo_id).path
  const cfg = await repos.config(path)
  if (!t.setup) return { cfg, prompts: prompts.read(path, cfg.steps).set }
  const pinned = JSON.parse(t.setup) as { cfg: Partial<FactoryConfig>; prompts: prompts.PromptSet }
  return { cfg: { ...cfg, ...pinned.cfg }, prompts: pinned.prompts }
}

const stepName = (stage: RunStage) => stage.replace(/^step:/, '')
const stepOf = (cfg: FactoryConfig, stage: RunStage): PipelineStep | undefined =>
  stage.startsWith('step:') ? cfg.steps.find((s) => s.name === stepName(stage)) : undefined

/** What runs once the code is written, in order. */
function afterCode(cfg: FactoryConfig): RunStage[] {
  const own = (after: PipelineStep['after']) => cfg.steps.filter((s) => s.after === after).map((s): RunStage => `step:${s.name}`)
  return [...own('implement'), 'verify', ...own('verify')]
}

function addApproval(taskId: number, gate: Gate, decision: Decision, comment?: string, messageId?: number) {
  db.run('INSERT INTO approvals (task_id, gate, decision, comment, at, message_id) VALUES (?, ?, ?, ?, ?, ?)',
    taskId, gate, decision, comment?.trim() || null, db.now(), messageId ?? null)
}

interface SpecRow { goal: string; criteria: string; touch_map: string; updated_at: string; original: string | null; draft: number | null }

function spec(taskId: number): TaskSpec | undefined {
  const r = db.get<SpecRow>('SELECT * FROM specs WHERE task_id = ?', taskId)
  return r ? { goal: r.goal, criteria: JSON.parse(r.criteria), touchMap: JSON.parse(r.touch_map), updatedAt: r.updated_at } : undefined
}

/** The spec as the agent wrote it, before the human edited it. */
function originalSpec(taskId: number): TaskSpec | undefined {
  const r = db.get<SpecRow>('SELECT * FROM specs WHERE task_id = ?', taskId)
  return r?.original ? JSON.parse(r.original) : undefined
}

function saveSpec(taskId: number, s: Omit<TaskSpec, 'updatedAt'>, original?: Omit<TaskSpec, 'updatedAt'>) {
  const at = db.now()
  db.run(`INSERT INTO specs (task_id, goal, criteria, touch_map, updated_at, original) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET goal = excluded.goal, criteria = excluded.criteria, touch_map = excluded.touch_map,
      updated_at = excluded.updated_at, original = COALESCE(excluded.original, original)`,
  taskId, s.goal, JSON.stringify(s.criteria), JSON.stringify(s.touchMap), at, original ? JSON.stringify({ ...original, updatedAt: at }) : null)
  // The draft it belongs to remembers the human's edits too, so going back to it brings them back.
  db.run('UPDATE spec_drafts SET current = ? WHERE task_id = ? AND n = (SELECT draft FROM specs WHERE task_id = ?)',
    JSON.stringify({ goal: s.goal, criteria: s.criteria, touchMap: s.touchMap }), taskId, taskId)
}

// ---------------------------------------------------------------- spec drafts and their page

interface DraftRow { n: number; original: string; current: string; page: string | null; format: SpecFormat; prompt: string | null; at: string; key: string }
type Contract = Omit<TaskSpec, 'updatedAt'>

function draftRow(taskId: number): DraftRow | undefined {
  return db.get<DraftRow>('SELECT d.* FROM spec_drafts d JOIN specs s ON s.task_id = d.task_id AND s.draft = d.n WHERE d.task_id = ?', taskId)
}

/** What the agent answering questions about the spec needs to know, and when that last changed. */
export function specForChat(taskId: number): { text: string; at: string } {
  const s = spec(taskId)
  if (!s) throw new HttpError(409, 'there is no spec yet')
  const t = taskRow(taskId)
  return { text: `Task: ${t.title}${t.body ? `\n${t.body}` : ''}\n\n${draftText(s, draftRow(taskId)?.page ?? undefined)}`, at: s.updatedAt }
}

/** What was said in the spec's chat since a time (set by discussions.ts, which builds on this module). */
let specTalk: (taskId: number, since: string) => string = () => ''
export function setSpecTalk(f: typeof specTalk) {
  specTalk = f
}

function draftInfos(taskId: number): SpecDraftInfo[] {
  return db.all<DraftRow>('SELECT n, format, prompt, at FROM spec_drafts WHERE task_id = ? ORDER BY n', taskId)
    .map((d) => ({ n: d.n, format: d.format, prompt: d.prompt ?? undefined, at: d.at }))
}

function specPage(taskId: number): SpecPage | undefined {
  const d = draftRow(taskId)
  const s = spec(taskId)
  if (!d?.page || !s) return undefined
  const o: Contract = JSON.parse(d.original)
  const stale = o.goal.trim() !== s.goal.trim() || JSON.stringify(o.criteria.map((c) => c.trim())) !== JSON.stringify(s.criteria.map((c) => c.trim()))
  return { n: d.n, format: d.format, ...(d.format === 'md' ? { text: d.page } : { url: `/html/${d.key}` }), stale }
}

/** A draft keeps what the human decided before it: their classes and their locks. */
function keepDecisions(taskId: number, touchMap: TouchItem[]): TouchItem[] {
  const out = touchMap.map((t) => ({ ...t }))
  for (const old of spec(taskId)?.touchMap ?? []) {
    const now = out.find((t) => t.path === old.path)
    if (now && old.classSource === 'human') Object.assign(now, { class: old.class, classSource: 'human' })
    if (old.locked) {
      if (now) now.locked = true
      else out.push({ ...old })
    }
  }
  return out
}

/** Make a draft the task's spec. */
function useDraft(taskId: number, n: number, current: Contract, original: Contract) {
  db.tx(() => {
    db.run('DELETE FROM specs WHERE task_id = ?', taskId)
    saveSpec(taskId, current, original)
    db.run('UPDATE specs SET draft = ? WHERE task_id = ?', n, taskId)
  })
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

/** Paths the human locked ("Don't touch"): files or globs. */
function lockedPaths(taskId: number): string[] {
  return (spec(taskId)?.touchMap ?? []).filter((t) => t.locked).map((t) => t.path)
}
const isLocked = (path: string, locks: string[]) => locks.some((g) => g === path || matchesGlob(path, g))

const taskText = (t: TaskRow) => `Task: ${t.title}${t.body ? `\n\nDetails:\n${t.body}` : ''}`

function specText(taskId: number): string | undefined {
  const s = spec(taskId)
  if (!s) return undefined
  const touch = s.touchMap.filter((t) => !t.locked)
  const locks = s.touchMap.filter((t) => t.locked)
  return `Task: ${taskRow(taskId).title}
Spec (approved by the human):
Goal: ${s.goal}
Acceptance criteria:
${s.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}
Touch map:
${touch.map((t) => `- ${t.path} (${t.class}): ${t.why}`).join('\n')}${locks.length ? `
Locked by the human, do not change (files or globs): ${locks.map((t) => t.path).join(', ')}` : ''}`
}

// ---------------------------------------------------------------- read API

export function list(repoId?: number): Task[] {
  const rows = repoId
    ? db.all<TaskRow>('SELECT * FROM tasks WHERE repo_id = ? ORDER BY updated_at DESC', repoId)
    : db.all<TaskRow>('SELECT * FROM tasks ORDER BY updated_at DESC')
  return rows.map(toTask)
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

// ---------------------------------------------------------------- human actions

function expect(id: number, states: TaskState[]): TaskRow {
  const r = taskRow(id)
  if (!states.includes(r.state)) throw new HttpError(409, `task ${id} is ${r.state.replace(/_/g, ' ')}; this needs ${states.map((s) => s.replace(/_/g, ' ')).join(' or ')}`)
  return r
}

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
    await beginImplement(id)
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
async function specDecisionNow(id: number, decision: Decision, comment?: string, edited?: unknown, messageId?: number): Promise<Task> {
  const r = expect(id, ['awaiting_spec_approval'])
  if (decision !== 'approved' && decision !== 'changes_requested') throw new HttpError(400, 'decision must be approved or changes_requested')
  if (decision === 'changes_requested' && !comment?.trim()) throw new HttpError(400, 'say what to change')
  if (edited !== undefined && edited !== null) {
    const cfg = await repos.config(repos.byId(r.repo_id).path)
    saveSpec(id, validateSpec(edited, cfg))
  }
  addApproval(id, 'spec_approval', decision, comment, messageId)
  if (decision === 'approved') {
    await beginImplement(id)
  } else {
    addFeedback(id, `Spec change requested: ${comment!.trim()}`)
    setState(id, 'speccing')
    await startRun(id, 'spec')
  }
  return toTask(taskRow(id))
}

/** A spec edited by the human, checked at the boundary. Classes that differ from the rules count as the human's. */
export function validateSpec(raw: unknown, cfg: FactoryConfig): Omit<TaskSpec, 'updatedAt'> {
  const bad = (m: string) => new HttpError(400, `spec: ${m}`)
  if (!raw || typeof raw !== 'object') throw bad('expected an object')
  const x = raw as Record<string, unknown>
  if (typeof x.goal !== 'string' || !x.goal.trim()) throw bad('the goal is empty')
  if (!Array.isArray(x.criteria) || x.criteria.length > 50 || !x.criteria.every((c) => typeof c === 'string')) throw bad('criteria must be a list of texts')
  if (!Array.isArray(x.touchMap) || x.touchMap.length > 200) throw bad('touchMap must be a list')
  const seen = new Set<string>()
  const touchMap = x.touchMap.map((raw): TouchItem => {
    const t = (raw ?? {}) as Record<string, unknown>
    const path = typeof t.path === 'string' ? t.path.trim().replace(/^\.?\//, '') : ''
    if (!path || path.startsWith('/') || path.split('/').includes('..')) throw bad(`bad path: ${JSON.stringify(t.path)}`)
    if (seen.has(path)) throw bad(`${path} is listed twice`)
    seen.add(path)
    const cls = t.class === 'important' || t.class === 'boring' ? (t.class as FileClass) : classify(path, cfg).class
    return {
      path, why: typeof t.why === 'string' ? t.why.slice(0, 500) : '', class: cls,
      classSource: cls === classify(path, cfg).class ? 'rule' : 'human', locked: t.locked === true || undefined,
    }
  })
  return { goal: x.goal.trim().slice(0, 4000), criteria: x.criteria.map((c) => (c as string).trim()).filter(Boolean).map((c) => c.slice(0, 1000)), touchMap }
}

// ---------------------------------------------------------------- messages (the task as a conversation)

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

/** Runs interrupted by a message: they resume their own session with the message as feedback. */
const steering = new Set<number>()

async function steer(id: number, text: string) {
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
      patchRun(run.id, { status: 'cancelled', finished_at: db.now(), error: 'stopped: the human asked for changes' })
      aborts.get(run.id)?.abort()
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

/** The newest session of a stage, so a new run can continue the agent's own conversation. */
function lastSession(id: number, stage: RunStage): string | undefined {
  return db.get<{ session_id: string }>('SELECT session_id FROM runs WHERE task_id = ? AND stage = ? AND session_id IS NOT NULL ORDER BY id DESC LIMIT 1', id, stage)?.session_id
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

export function answer(id: number, text: string): Promise<Task> {
  return exclusive(id, () => answerNow(id, text))
}
async function answerNow(id: number, text: string): Promise<Task> {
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

const lastRun = (id: number) => db.get<RunRow>('SELECT * FROM runs WHERE task_id = ? ORDER BY id DESC LIMIT 1', id)

/** Failed task: try the failed stage again with a fresh retry budget. */
export function retry(id: number): Promise<Task> {
  return exclusive(id, () => retryNow(id))
}
async function retryNow(id: number): Promise<Task> {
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

export function merge(id: number, input: { force?: boolean } = {}): Promise<Task> {
  return exclusive(id, () => mergeNow(id, input))
}
async function mergeNow(id: number, input: { force?: boolean }): Promise<Task> {
  const r = expect(id, ['ready_to_merge'])
  const repo = repos.byId(r.repo_id)
  if (r.pr_number && repo.github) {
    await gitHost.mergePull(repo.github, r.pr_number)
  } else if (!(await git.isAncestor(repo.path, r.branch!, r.base))) {
    // Local repo without a host: merge into base only when base is checked out and clean, like a human would.
    const current = (await git.git(repo.path, ['symbolic-ref', '--short', 'HEAD']).catch(() => '')).trim()
    const dirty = (await git.status(repo.path)).split('\n').some((l) => l && !l.startsWith('??'))
    if (current !== r.base || dirty) {
      if (!input.force) throw new HttpError(409, `merge it yourself: git -C ${repo.path} checkout ${r.base} && git merge --no-ff ${r.branch} (base must be checked out and clean for Factory to merge)`)
    } else {
      try {
        await git.git(repo.path, ['-c', 'user.name=Factory', '-c', 'user.email=factory@localhost', 'merge', '--no-ff', '-m', `Merge ${r.branch}: ${r.title}`, r.branch!])
      } catch (e) {
        // Leave the human's checkout as it was, not half-merged.
        await git.git(repo.path, ['merge', '--abort']).catch(() => {})
        throw new HttpError(409, `merge failed (conflicts?), nothing changed: ${(e as Error).message}`)
      }
    }
  }
  addApproval(id, 'merge', 'approved', input.force ? 'merged by hand' : undefined)
  await finish(id)
  return toTask(taskRow(id))
}

async function finish(id: number) {
  const r = taskRow(id)
  await preview.stopTask(id)
  if (r.worktree) await git.removeWorktree(repos.byId(r.repo_id).path, r.worktree)
  setState(id, 'done', { worktree: null, limit_until: null })
  notify('Merged', `#${id} ${r.title}`, id)
}

export async function remove(id: number) {
  const r = taskRow(id)
  for (const run of db.all<RunRow>("SELECT * FROM runs WHERE task_id = ? AND status IN ('queued', 'running', 'waiting_limit')", id)) {
    aborts.get(run.id)?.abort()
    patchRun(run.id, { status: 'cancelled', finished_at: db.now() })
  }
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
    db.run('UPDATE tasks SET parent_id = NULL WHERE parent_id = ?', id)
    db.run('DELETE FROM tasks WHERE id = ?', id)
  })
  emit({ type: 'task', taskId: id })
}

// ---------------------------------------------------------------- code review gate (from review.ts)

review.setTaskContext((taskId) => specText(taskId))
review.setDecisionHandler((taskId, reviewKey, decision, comment) => exclusive(taskId, async () => {
  const r = expect(taskId, ['awaiting_review'])
  // An old tab can show a review of an earlier version: only the current review counts for the gate.
  if (r.review_key !== reviewKey) throw new HttpError(409, 'this review is out of date: the agent changed the code since. Open the current review from the task.')
  if (decision === 'approved') return openPullRequest(taskId)
  const notes = r.review_key
    ? db.all<{ file: string; symbol: string; messages: string }>('SELECT file, symbol, messages FROM ask_threads WHERE review_key = ?', r.review_key)
      .map((t) => `- ${t.symbol} in ${t.file}: ${JSON.parse(t.messages)[0]?.text ?? ''}`)
    : []
  await codeChanges(taskId, `${comment?.trim() ?? ''}${notes.length ? `${comment?.trim() ? '\n' : ''}Questions the reviewer asked while reviewing (context):\n${notes.join('\n')}` : ''}`, undefined, true)
}))

async function openPullRequest(id: number) {
  const r = taskRow(id)
  const repo = repos.byId(r.repo_id)
  const cfg = await repos.config(repo.path)
  if (cfg.git.host === 'github' && repo.github) {
    await git.push(repo.path, r.branch!, env.github.token)
    const s = spec(id)
    const body = [
      s ? `## Goal\n${s.goal}\n\n## Acceptance criteria\n${s.criteria.map((c) => `- [x] ${c}`).join('\n')}` : r.body,
      `\nOpened by Factory (task #${id}) after human review.`,
    ].join('\n')
    const pr = (await gitHost.findOpenPull(repo.github, r.branch!)) ??
      (await gitHost.createPull(repo.github, { title: r.title, body, head: r.branch!, base: r.base.replace(/^origin\//, '') }))
    setState(id, 'ready_to_merge', { pr_number: pr.number, pr_url: pr.url })
    notify('Pull request ready', `#${id} ${r.title}: ${pr.url}`, id)
  } else {
    setState(id, 'ready_to_merge')
    notify('Ready to merge', `#${id} ${r.title} (local branch ${r.branch})`, id)
  }
}

/** Notice PRs merged on GitHub. */
export async function pollMerged() {
  for (const r of db.all<TaskRow>("SELECT * FROM tasks WHERE state = 'ready_to_merge' AND pr_number IS NOT NULL")) {
    const repo = repos.byId(r.repo_id)
    if (!repo.github) continue
    try {
      const pr = await gitHost.getPull(repo.github, r.pr_number!)
      if (pr.merged) {
        addApproval(r.id, 'merge', 'approved', 'merged on GitHub')
        await finish(r.id)
      } else if (pr.state === 'closed') {
        setState(r.id, 'failed', { error: `PR #${r.pr_number} was closed on GitHub without merging. Retry runs the checks again and opens a new PR after review.` })
        notify('PR closed', `#${r.id} ${r.title}: PR #${r.pr_number} closed without merging`, r.id)
      }
    } catch (e) {
      console.warn(`[pipeline] could not check PR #${r.pr_number}:`, (e as Error).message)
    }
  }
}

// ---------------------------------------------------------------- stage runs

const aborts = new Map<number, AbortController>()

function providerFor(cfg: FactoryConfig, stage: RunStage): ProviderName {
  if (stage.startsWith('step:')) return stepOf(cfg, stage)?.agent ?? cfg.agents.default
  return stage === 'spec' ? cfg.agents.spec : stage === 'implement' ? cfg.agents.implement : cfg.agents.review
}

/** The model factory.yaml names for a stage. It belongs to the stage's agent: another one gets its own default. */
function modelFor(cfg: FactoryConfig, stage: RunStage, agent: ProviderName): string | undefined {
  const own = stage === 'spec' ? cfg.models.spec : stage === 'implement' ? cfg.models.implement : stage === 'verify' ? cfg.models.review : stepOf(cfg, stage)?.model
  return (agent === providerFor(cfg, stage) && own) || defaultModel(cfg, agent)
}

/** Only commands run in this stage, so it needs no plan. */
const needsNoAgent = (cfg: FactoryConfig, stage: RunStage) => !!stepOf(cfg, stage)?.command || (stage === 'verify' && cfg.skip.includes('ai_review'))

/**
 * Queue a stage run. `resume` continues an earlier session of the same agent (the agent keeps its memory
 * of the task); `note` tells it why it is resumed.
 */
async function startRun(taskId: number, stage: RunStage, opts: { agent?: ProviderName; resume?: string; note?: Note } = {}) {
  const { cfg } = await setupOf(taskId)
  const preferred = providerFor(cfg, stage)
  const agent = opts.agent ?? (await chooseAgent(cfg, preferred))
  // A session only resumes on the agent that made it.
  const resume = agent === preferred && opts.resume && lastAgentOf(opts.resume) === agent ? opts.resume : null
  const runId = db.run('INSERT INTO runs (task_id, stage, agent, status, session_id, attempt, started_at, no_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    taskId, stage, agent, 'queued', resume, 0, db.now(), needsNoAgent(cfg, stage) ? 1 : 0)
  if (resume && opts.note) resumeNotes.set(runId, opts.note)
  emit({ type: 'run', taskId, runId })
  enqueue(runId)
}

function lastAgentOf(session: string): ProviderName | undefined {
  return db.get<{ agent: ProviderName }>('SELECT agent FROM runs WHERE session_id = ? ORDER BY id DESC LIMIT 1', session)?.agent
}

/** Why a resumed run is resumed, when it isn't a limit pause or a message (in memory; a restart falls back to resume-limit). */
type Note = 'resume-limit' | 'resume-message' | 'resume-changes'
const resumeNotes = new Map<number, Note>()

/** While a provider is paused for its limit, on_limit: switch_agent sends new stages to the other one. */
async function chooseAgent(cfg: FactoryConfig, preferred: ProviderName): Promise<ProviderName> {
  if (cfg.limits.on_limit !== 'switch_agent' || !usage.pausedUntil(preferred)) return preferred
  const other: ProviderName = preferred === 'claude' ? 'codex' : 'claude'
  return !usage.pausedUntil(other) && (await providers[other].available()) ? other : preferred
}

/** While claude is paused, on_limit: api_key runs on the key (up to the monthly cap). */
function useApiKey(cfg: FactoryConfig, agent: ProviderName): boolean {
  return cfg.limits.on_limit === 'api_key' && agent === 'claude' && !!env.anthropicApiKey &&
    !!usage.pausedUntil('claude') && usage.apiSpendThisMonth() < cfg.limits.api_key_monthly_cap
}

/** Queue a run (new, retried or resumed). Its session id, if any, is resumed. */
function enqueue(runId: number, opts: { apiKey?: boolean } = {}) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  void setupOf(t.id).then((setup) => {
    const { cfg } = setup
    if (!r.no_agent && useApiKey(cfg, r.agent)) opts = { apiKey: true }
    return schedule({
      priority: 'background', provider: r.agent, maxParallel: cfg.limits.max_parallel_runs,
      reserve: cfg.limits.reserve_for_review, onApiKey: opts.apiKey || !!r.no_agent,
      start: () => execute(runId, setup, opts),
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

async function execute(runId: number, setup: Setup, opts: { apiKey?: boolean }) {
  const { cfg } = setup
  let r = runRow(runId)
  if (r.status === 'cancelled') return
  const t = taskRow(r.task_id)
  const repo = repos.byId(t.repo_id)
  const resuming = !!r.session_id
  patchRun(runId, { status: 'running', resume_at: null })
  patchTask(t.id, { limit_until: null })
  log(runId, 'status', `${resuming ? 'Resuming' : 'Starting'} ${stepName(r.stage)}${r.no_agent ? '' : ` on ${r.agent}`}${opts.apiKey ? ' (API key)' : ''}`)
  const abort = new AbortController()
  aborts.set(runId, abort)
  try {
    if (r.stage === 'verify') return await executeVerify(runId, setup, abort.signal)
    if (r.stage !== 'spec' && r.stage !== 'implement') return await executeStep(runId, setup, opts, abort.signal)
    const req = await buildRequest(r, t, repo.path, setup)
    const note = resumeNotes.get(runId) ?? 'resume-limit'
    resumeNotes.delete(runId)
    const result = await callAgent<any>(r, cfg, opts, abort.signal, {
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
    dropFeedback(t.id, usedFeedback.get(runId) ?? 0)
    usedFeedback.delete(runId)
    r = runRow(runId)
    if (r.stage === 'spec') await afterSpec(t.id, result.data, cfg)
    else await afterImplement(t.id, runId, result.data, result.text)
  } catch (e) {
    if (runRow(runId).status === 'cancelled') return
    if (steering.delete(runId)) {
      // Stopped by a message: resume the same session with the message as feedback.
      patchRun(runId, { status: 'queued' })
      resumeNotes.set(runId, 'resume-message')
      enqueue(runId)
      return
    }
    if (e instanceof LimitError) return onLimit(runId, e, cfg, opts)
    await onError(runId, e as Error, cfg)
  } finally {
    aborts.delete(runId)
  }
}

/** Send one request to the run's agent, and keep exactly what was sent. */
async function callAgent<T>(r: RunRow, cfg: FactoryConfig, opts: { apiKey?: boolean }, signal: AbortSignal, req: AgentRequest): Promise<AgentResult<T>> {
  const modelName = modelFor(cfg, r.stage, r.agent)
  db.run('INSERT INTO run_prompts (run_id, at, agent, model, system, prompt, answer, resumed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    r.id, db.now(), r.agent, modelOf(r.agent, { ...req, modelName }), req.system ?? '', req.prompt, JSON.stringify(req.schema, null, 2) ?? '', r.session_id ? 1 : 0)
  const result = await providers[r.agent].run<T>({
    ...req, modelName, signal, persist: true, resume: r.session_id ?? undefined,
    apiKey: opts.apiKey ? env.anthropicApiKey : undefined,
    onSession: (id) => db.run('UPDATE runs SET session_id = ? WHERE id = ?', id, r.id),
    onLog: (kind, text) => log(r.id, kind, text),
  })
  if (opts.apiKey) usage.addApiSpend(result.costUsd)
  else usage.succeeded(r.agent)
  return result
}

async function buildRequest(r: RunRow, t: TaskRow, repoPath: string, { cfg, prompts: set }: Setup): Promise<AgentRequest> {
  const feedback = peekFeedback(t.id)
  usedFeedback.set(r.id, feedback.length)
  for (const f of feedback) log(r.id, 'status', `Feedback for this run: ${f}`)
  const fb = feedback.length ? `Feedback to address:\n${feedback.map((f) => `- ${f.replace(/\n/g, '\n  ')}`).join('\n')}` : ''
  if (r.stage === 'spec') {
    const prev = spec(t.id)
    const talk = prev ? specTalk(t.id, draftRow(t.id)?.at ?? '') : ''
    return {
      cwd: repoPath, tools: 'read', schema: SPEC_SCHEMA,
      ...prompts.fill(set, 'spec', {
        task: taskText(t), feedback: fb,
        draft: prev ? prompts.text(set, 'spec-change', { draft: draftText(prev, draftRow(t.id)?.page ?? undefined) }) : '',
        talk: talk ? `What the human and an agent said about this draft (context):\n${talk}` : '',
        page_rules: prompts.text(set, `spec-page-${cfg.spec.format}`),
      }),
    }
  }
  // implement: one worktree per task (SPEC §4)
  // The approved page goes along once; a resumed session has read it already.
  const page = r.session_id ? null : draftRow(t.id)?.page
  const wt = await ensureWorktree(t, repoPath, cfg)
  return {
    cwd: wt, tools: 'edit', schema: IMPLEMENT_SCHEMA,
    ...prompts.fill(set, 'implement', {
      spec: specText(t.id) ?? taskText(t), feedback: fb,
      page: page ? `The page that explained this spec to the human. Follow its design; where it differs from the spec above, the spec wins:\n<page>\n${pageForBuild(page)}\n</page>` : '',
      checks: cfg.verify.commands.length ? `Factory will run these checks afterwards: ${cfg.verify.commands.join('; ')}.` : '',
    }),
  }
}

async function ensureWorktree(t: TaskRow, repoPath: string, cfg: FactoryConfig): Promise<string> {
  if (t.worktree && existsSync(t.worktree)) return t.worktree
  const slug = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  const branch = t.branch ?? `${cfg.git.branch_prefix}${t.id}-${slug}`
  const dir = resolve(env.worktreeDir, `task-${t.id}`)
  mkdirSync(env.worktreeDir, { recursive: true })
  if (existsSync(dir)) await git.removeWorktree(repoPath, dir)
  await git.addWorktree(repoPath, dir, branch, t.base)
  patchTask(t.id, { branch, worktree: dir })
  return dir
}

const IMPLEMENT_SCHEMA = {
  type: 'object', required: ['status', 'summary', 'labels'],
  properties: {
    status: { type: 'string', enum: ['done', 'question'] },
    question: { type: 'string' },
    summary: { type: 'string' },
    labels: { type: 'array', items: { type: 'object', required: ['file', 'symbol', 'word', 'sentence'],
      properties: { file: { type: 'string' }, symbol: { type: 'string' }, word: { type: 'string' }, sentence: { type: 'string' } } } },
  },
}
const REVIEW_SCHEMA = {
  type: 'object', required: ['pass', 'summary', 'issues'],
  properties: {
    pass: { type: 'boolean' },
    summary: { type: 'string' },
    issues: { type: 'array', items: { type: 'object', required: ['file', 'severity', 'text'],
      properties: { file: { type: 'string' }, line: { type: 'number' }, severity: { type: 'string', enum: ['blocker', 'minor'] }, text: { type: 'string' } } } },
  },
}

async function afterSpec(id: number, data: any, cfg: FactoryConfig) {
  // Validate at the boundary: the agent's answer.
  if (!data || typeof data.goal !== 'string' || !Array.isArray(data.criteria) || !Array.isArray(data.touchMap)) throw new Error('spec agent returned an invalid spec')
  const touchMap: TouchItem[] = data.touchMap
    .filter((x: any) => x && typeof x.path === 'string')
    .map((x: any) => ({ path: x.path.replace(/^\.?\//, ''), why: String(x.why ?? ''), class: classify(x.path.replace(/^\.?\//, ''), cfg).class, classSource: 'rule' as const }))
  const fresh = { goal: String(data.goal), criteria: data.criteria.map(String), touchMap: touchMap.map((t) => ({ ...t })) }
  const current = { ...fresh, touchMap: keepDecisions(id, touchMap) }
  const n = (db.get<{ n: number | null }>('SELECT MAX(n) AS n FROM spec_drafts WHERE task_id = ?', id)?.n ?? 0) + 1
  const asked = n > 1 ? db.get<{ comment: string | null }>("SELECT comment FROM approvals WHERE task_id = ? AND gate = 'spec_approval' AND decision = 'changes_requested' ORDER BY id DESC LIMIT 1", id)?.comment : undefined
  const page = cleanPage(data.page)
  db.run('INSERT INTO spec_drafts (task_id, n, original, current, page, format, prompt, at, key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, n, JSON.stringify(fresh), JSON.stringify(current), page ?? null, cfg.spec.format, asked ?? null, db.now(), randomBytes(16).toString('hex'))
  useDraft(id, n, current, fresh)
  if (cfg.gates.spec_approval) {
    setState(id, 'awaiting_spec_approval')
    notify('Spec ready for approval', `#${id} ${taskRow(id).title}`, id)
  } else await beginImplement(id)
}

async function beginImplement(id: number) {
  setState(id, 'implementing')
  await startRun(id, 'implement')
}

async function afterImplement(id: number, runId: number, data: any, text: string) {
  const t = taskRow(id)
  if (data?.status === 'question' && data.question) {
    setState(id, 'blocked', { question: String(data.question) })
    notify('Agent has a question', `#${id} ${t.title}: ${data.question}`, id)
    return
  }
  const repo = repos.byId(t.repo_id)
  if (data?.summary) log(runId, 'text', String(data.summary))

  // "Don't touch": changes to locked paths are reverted and the agent is told to do without them.
  const hits = await revertLocked(runId, t)
  if (hits.length) {
    const cfg = await repos.config(repo.path)
    const attempts = t.attempts + 1
    if (attempts > cfg.limits.max_retries) {
      setState(id, 'failed', { attempts, error: `The agent kept changing locked paths (${hits.join(', ')}). Unlock them on the spec, or retry with a hint.` })
      notify('Task failed', `#${id} ${t.title}: kept changing locked paths`, id)
      return
    }
    addFeedback(id, `You changed paths the human locked ("Don't touch"): ${hits.join(', ')}. Factory reverted those changes. Do the task without changing them. If that is impossible, stop and ask the human (status "question").`)
    patchTask(id, { attempts })
    await startRun(id, 'implement', { resume: runRow(runId).session_id ?? undefined, note: 'resume-changes' })
    return
  }

  const sha = await git.commitAll(t.worktree!, `${t.title}\n\n${data?.summary ?? text.slice(0, 500)}\n\nFactory task #${id}`)
  if (sha) log(runId, 'status', `Committed ${sha.slice(0, 10)}`)
  const head = await git.resolveSha(t.worktree!, 'HEAD')
  if (head === (await git.resolveSha(repo.path, t.base))) throw new Error('the agent finished without changing any files')
  if (Array.isArray(data?.labels)) await review.storeAgentLabels(repo.path, head, data.labels.filter((l: any) => l && typeof l.file === 'string'))
  await advance(id, (await setupOf(id)).cfg, 'implement')
}

/** Undo changes to the paths the human locked. Returns those paths. */
async function revertLocked(runId: number, t: TaskRow): Promise<string[]> {
  const locks = lockedPaths(t.id)
  if (!locks.length) return []
  const hits = (await git.worktreeChanges(t.worktree!, t.base)).map((c) => c.path).filter((p) => isLocked(p, locks))
  if (hits.length) {
    await git.restorePaths(t.worktree!, t.base, hits)
    log(runId, 'locked', hits.join('\n'))
  }
  return hits
}

/** Start what comes after a finished stage; after the last one the human reviews. */
async function advance(id: number, cfg: FactoryConfig, done: RunStage) {
  const order = afterCode(cfg)
  const next = done === 'implement' ? order[0] : order[order.indexOf(done) + 1]
  if (!next) return toReview(id, cfg)
  setState(id, 'verifying')
  await startRun(id, next)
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

interface Verdict { pass: boolean; summary: string; issues: { file: string; line?: number; severity: 'blocker' | 'minor'; text: string }[] }

/** Validate at the boundary: what a reviewing agent answered. */
function verdict(d: any, who: string): Verdict {
  if (!d || typeof d.pass !== 'boolean') throw new Error(`${who} returned an invalid answer`)
  return { pass: d.pass, summary: String(d.summary ?? ''), issues: (Array.isArray(d.issues) ? d.issues : []).filter((i: any) => i && i.text) }
}
const issueText = (i: Verdict['issues'][number]) => `${i.file}${i.line ? `:${i.line}` : ''}: ${i.text}`

/** One of the repo's own steps: its command, or an agent with its instructions. */
async function executeStep(runId: number, { cfg, prompts: set }: Setup, opts: { apiKey?: boolean }, signal: AbortSignal) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  const wt = t.worktree!
  const step = stepOf(cfg, r.stage)
  if (!step) throw new Error(`factory.yaml has no step ${stepName(r.stage)}`)
  let found: Verdict
  if (step.command) {
    log(runId, 'tool', `$ ${step.command}`)
    const res = await sh(step.command, wt, signal)
    if (signal.aborted) throw new Error('cancelled')
    log(runId, res.ok ? 'text' : 'error', `${res.ok ? 'passed' : `failed (exit ${res.exitCode})`}: ${step.command}`)
    found = { pass: res.ok, summary: res.ok ? '' : `\`${step.command}\` failed (exit ${res.exitCode}).${res.output.trim() ? ` Output:\n${res.output.trim().slice(-3000)}` : ''}`, issues: [] }
  } else {
    const diff = await git.unifiedDiff(wt, t.base, 'HEAD')
    const res = await callAgent(r, cfg, opts, signal, {
      cwd: wt, tools: step.tools, schema: REVIEW_SCHEMA,
      ...prompts.fill(set, 'step', {
        name: step.name, instructions: set.steps[step.name] ?? '', spec: specText(t.id) ?? taskText(t), diff: diff.slice(0, 120_000),
        may_edit: step.tools === 'edit' ? 'You may change files; Factory commits them.' : 'Only read: do not change files.',
      }),
    })
    if (signal.aborted) throw new Error('cancelled')
    patchRun(runId, { tokens: r.tokens + res.tokens, cost_usd: r.cost_usd + res.costUsd, session_id: res.sessionId })
    found = verdict(res.data, `the step ${step.name}`)
    log(runId, 'text', [`${found.pass ? '✓' : '✗'} ${found.summary}`, ...found.issues.map((i) => `- ${issueText(i)}`)].join('\n'))
  }
  if (step.tools === 'edit') {
    await revertLocked(runId, t)
    const sha = await git.commitAll(wt, `${step.name}: ${t.title}\n\nFactory task #${t.id}`)
    if (sha) log(runId, 'status', `Committed ${sha.slice(0, 10)}`)
  } else {
    // Everything was committed before the step: what is left over now is not part of the change.
    await git.git(wt, ['reset', '-q', '--hard'])
    await git.git(wt, ['clean', '-fdq'])
  }
  patchRun(runId, { status: 'done', finished_at: db.now() })
  if (found.pass) return advance(t.id, cfg, r.stage)
  const why = `The step "${step.name}" found something: ${found.summary}${found.issues.map((i) => `\n- ${issueText(i)}`).join('')}`
  if (step.on_fail === 'implement') return sendBack(t.id, cfg, `Step ${step.name}`, why)
  setState(t.id, 'blocked', { question: why, blocked_step: r.stage })
  notify('A step needs you', `#${t.id} ${t.title}: ${step.name}`, t.id)
}

/**
 * Run one verify command. It runs agent-written code, so it gets no Factory secrets, and it runs in its own
 * process group: a timeout or a cancel kills everything it started (test runners, servers), not just `sh`.
 */
export function sh(cmd: string, cwd: string, signal: AbortSignal): Promise<VerifyResult> {
  return new Promise((resolve) => {
    const p = spawn('sh', ['-c', cmd], { cwd, detached: true, env: safeEnv({ CI: '1' }) })
    let out = ''
    let timedOut = false
    const add = (c: Buffer) => (out = (out + c).slice(-20_000))
    p.stdout.on('data', add)
    p.stderr.on('data', add)
    const killGroup = () => {
      try {
        process.kill(-p.pid!, 'SIGKILL')
      } catch { /* already gone */ }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killGroup()
    }, env.verifyTimeoutMs)
    signal.addEventListener('abort', killGroup, { once: true })
    p.on('error', (e) => { out += `\n${e.message}` })
    p.on('exit', () => {
      // Grandchildren may still hold the pipes open; the group is done once sh exits or was killed.
      setTimeout(() => {
        p.stdout.destroy()
        p.stderr.destroy()
      }, 2000).unref()
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', killGroup)
      if (timedOut) out += `\n(timed out after ${Math.round(env.verifyTimeoutMs / 1000)} s)`
      resolve({ command: cmd, ok: code === 0 && !timedOut, exitCode: code ?? -1, output: out.slice(-6000) })
    })
  })
}

async function executeVerify(runId: number, { cfg, prompts: set }: Setup, signal: AbortSignal) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  const wt = t.worktree!
  const commands: VerifyResult[] = []
  for (const c of cfg.verify.commands) {
    log(runId, 'tool', `$ ${c}`)
    const res = await sh(c, wt, signal)
    if (signal.aborted) throw new Error('cancelled')
    log(runId, res.ok ? 'text' : 'error', `${res.ok ? 'passed' : `failed (exit ${res.exitCode})`}: ${c}`)
    commands.push(res)
    if (!res.ok) break
  }
  let ai: VerifyReport['ai']
  const skipAi = cfg.skip.includes('ai_review')
  if (!skipAi && commands.every((c) => c.ok)) {
    const diff = await git.unifiedDiff(wt, t.base, 'HEAD')
    // Never on the API key: this call always runs on the plan.
    const res = await callAgent(r, cfg, {}, signal, {
      cwd: wt, tools: 'read', schema: REVIEW_SCHEMA,
      ...prompts.fill(set, 'ai-review', { spec: specText(t.id) ?? taskText(t), diff: diff.slice(0, 120_000) }),
    })
    if (signal.aborted) throw new Error('cancelled')
    ai = { provider: r.agent, ...verdict(res.data, 'the review agent') }
    patchRun(runId, { tokens: r.tokens + res.tokens, cost_usd: r.cost_usd + res.costUsd, session_id: res.sessionId })
  }
  const report: VerifyReport = { at: db.now(), commands, ai, ok: commands.every((c) => c.ok) && (skipAi || (ai?.pass ?? false)) }
  db.run('INSERT OR REPLACE INTO verify_reports (task_id, report) VALUES (?, ?)', t.id, JSON.stringify(report))
  patchRun(runId, { status: 'done', finished_at: db.now() })

  if (!report.ok) {
    const failed = commands.find((c) => !c.ok)
    const why = failed
      ? `Check failed: \`${failed.command}\` (exit ${failed.exitCode}). Output:\n${failed.output.slice(-3000)}`
      : `AI review found blockers: ${ai!.summary}\n${ai!.issues.filter((i) => i.severity === 'blocker').map(issueText).join('\n')}`
    return sendBack(t.id, cfg, 'Verify', why)
  }
  await advance(t.id, cfg, 'verify')
}

/** The code is ready: open its review, or the pull request if nobody has to look. */
async function toReview(id: number, cfg: FactoryConfig) {
  const t = taskRow(id)
  const repo = repos.byId(t.repo_id)
  const rv = await review.openReview({ repo: repo.path, base: t.base, head: t.branch!, taskId: t.id })
  // Classes the human picked on the spec win in the review too.
  for (const item of spec(t.id)?.touchMap ?? []) {
    if (item.classSource === 'human' && rv.files.some((f) => f.path === item.path)) await review.setFile(rv.key, { path: item.path, override: item.class })
  }
  setState(t.id, 'awaiting_review', { review_key: rv.key, attempts: 0 })
  if (cfg.gates.code_review === 'off') {
    try {
      await openPullRequest(t.id)
      addApproval(t.id, 'code_review', 'approved', 'gate off')
    } catch (e) {
      // The checks passed: don't redo them. The human can open the review and approve to try the PR again.
      patchTask(t.id, { error: `Opening the PR failed: ${(e as Error).message}` })
      notify('PR failed', `#${t.id} ${t.title}: ${(e as Error).message}`, t.id)
    }
  } else notify('Ready for review', `#${t.id} ${t.title}`, t.id)
}

// ---------------------------------------------------------------- limits and errors

async function onLimit(runId: number, e: LimitError, cfg: FactoryConfig, opts: { apiKey?: boolean }) {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  if (e.sessionId) db.run('UPDATE runs SET session_id = ? WHERE id = ?', e.sessionId, runId)
  if (opts.apiKey) {
    // The API key's own limit: no more fallbacks, wait for the plan.
    log(runId, 'error', `API key run stopped: ${e.message}`)
  }
  const until = usage.pause(r.agent, e.resetAt)
  log(runId, 'status', `${e.message}. Paused until ${new Date(until).toISOString()}.`)

  if (!opts.apiKey && cfg.limits.on_limit === 'switch_agent') {
    const other: ProviderName = r.agent === 'claude' ? 'codex' : 'claude'
    if (!usage.pausedUntil(other) && (await providers[other].available())) {
      patchRun(runId, { status: 'cancelled', finished_at: db.now(), error: `switched to ${other} at the plan limit` })
      if (r.stage === 'spec' || r.stage === 'implement') addFeedback(t.id, `Another agent started this stage and stopped at a usage limit. Check the worktree (git status, git diff) and continue from there.`)
      log(runId, 'status', `Switching to ${other}`)
      await startRun(t.id, r.stage, { agent: other })
      return
    }
  }
  if (!opts.apiKey && cfg.limits.on_limit === 'api_key' && r.agent === 'claude' && env.anthropicApiKey &&
      usage.apiSpendThisMonth() < cfg.limits.api_key_monthly_cap) {
    log(runId, 'status', 'Continuing on the API key')
    patchRun(runId, { status: 'queued' })
    enqueue(runId, { apiKey: true })
    return
  }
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
