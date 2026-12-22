// M1 review (SPEC §6): diff → classify → what was asked → AI overview, notes and scope check → Ask / flow → approve.
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as git from './git.ts'
import * as db from './db.ts'
import * as prompts from './prompts.ts'
import * as repos from './repos.ts'
import { defaultModel } from './agents/model.ts'
import { env } from './env.ts'
import { HttpError } from './repos.ts'
import { classify } from './config.ts'
import { languageOf, SymbolIndex, type Def } from './codeintel.ts'
import { findAsked, NOTHING } from './asked.ts'
import { numberBlocks, parseBlocks, splitDiff } from './blocks.ts'
import {
  askedText, BEHAVIORS_SCHEMA, fence, fileAsk, fileNotes, hash, notedKey, NOTES_SCHEMA, OVERVIEW_SCHEMA, saveBehaviors, saveNotes,
  SCOPE_SCHEMA, scopeKey, whyKey, type Explained, type NotesAnswer, type Overview, type ScopeAnswer,
} from './notes.ts'
import { interactive, providers } from './agents/index.ts'
import { schedule } from './queue.ts'
import type { AgentRequest } from './agents/types.ts'
import type { GitHost } from './github.ts'
import type {
  AskTarget, AskThread, ChangedFile, Decision, FactoryConfig, FileNotes, FileView, Flow, FlowStep, Review, ReviewComment, ReviewRef,
} from '../shared/types.ts'

interface State extends Explained {
  ref: ReviewRef
  baseSha: string
  headSha: string
  taskId?: number
  pr?: { number: number; url: string }
  commits: Review['commits']
  files: Omit<ChangedFile, 'class' | 'classSource' | 'reviewed' | 'summary' | 'aiReason' | 'blockCount'>[]
  cfg: FactoryConfig
  index: SymbolIndex
  aiStatus: Review['aiStatus']
  aiError?: string
  notesStatus: Review['notesStatus']
  notesError?: string
  askStatus: Review['askStatus']
  /** Settles when `asked` is known. Session logs can be large, so the page doesn't wait for them. */
  askReady: Promise<void>
  scopeStatus: Review['scopeStatus']
  /** Task spec, sent as context to Ask (SPEC §6.3). */
  intentExtra?: string
}

const states = new Map<string, Promise<State>>()
/** Most reviews kept in memory (each holds a repo index); older ones are rebuilt from SQLite on demand. */
const MAX_STATES = 8

/** One in-flight promise per key: concurrent callers share it. */
const inflight = new Map<string, Promise<unknown>>()
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let p = inflight.get(key) as Promise<T> | undefined
  if (!p) {
    p = fn().finally(() => inflight.delete(key))
    inflight.set(key, p)
  }
  return p
}

/** Run calls with the same key one after another (Ask on one thread). */
const chains = new Map<string, Promise<unknown>>()
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  chains.set(key, next)
  next.finally(() => chains.get(key) === next && chains.delete(key)).catch(() => {})
  return next
}
const MAX_DIFF = 150_000

/** Pipeline hook: a task review was approved or sent back. Set by pipeline.ts (avoids an import cycle). */
let onDecision: ((taskId: number, reviewKey: string, decision: Decision, comment?: string) => Promise<void>) | undefined
export function setDecisionHandler(fn: typeof onDecision) {
  onDecision = fn
}
/** Same for the review of a discussion's pull request. Set by discussions.ts. */
let onDiscussionDecision: ((discussionId: number, reviewKey: string, decision: Decision, said: string) => Promise<void>) | undefined
export function setDiscussionDecisionHandler(fn: typeof onDiscussionDecision) {
  onDiscussionDecision = fn
}
const discussionOf = (key: string) => db.get<{ id: number }>('SELECT id FROM discussions WHERE review_key = ?', key)?.id

/** Pipeline hook: extra context (the task spec) for a task's review. */
let taskContext: ((taskId: number) => string | undefined) | undefined
export function setTaskContext(fn: typeof taskContext) {
  taskContext = fn
}

// ---------------------------------------------------------------- open

export async function openReview(input: { repo: string; base?: string; head: string; taskId?: number; pr?: { number: number; url: string; title?: string; body?: string } }): Promise<Review> {
  if (typeof input.repo !== 'string' || typeof input.head !== 'string' || !input.head) throw new HttpError(400, 'repo and head are required')
  const repo = resolve(input.repo)
  if (!(await git.isRepo(repo))) throw new HttpError(400, `not a git repo: ${repo}`)
  const base = input.base || (await git.defaultBranch(repo))
  const headSha = await git.resolveSha(repo, input.head).catch(() => { throw new HttpError(400, `unknown branch or commit: ${input.head}`) })
  const baseTip = await git.resolveSha(repo, base).catch(() => { throw new HttpError(400, `unknown base: ${base}`) })
  const baseSha = await git.mergeBase(repo, baseTip, headSha)
  const key = hash(`${repo}|${baseSha}|${headSha}`)
  db.run(
    `INSERT INTO reviews (key, repo, base, head, base_sha, head_sha, task_id, pr_number, pr_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET created_at = excluded.created_at, task_id = COALESCE(excluded.task_id, task_id),
       pr_number = COALESCE(excluded.pr_number, pr_number), pr_url = COALESCE(excluded.pr_url, pr_url)`,
    key, repo, base, input.head, baseSha, headSha, input.taskId ?? null, input.pr?.number ?? null, input.pr?.url ?? null, db.now(),
  )
  if (input.pr?.title) db.cacheSet(`pr:${key}`, { title: input.pr.title, body: input.pr.body ?? '' })
  // Opened by hand before its task got here: what was asked is found in another place for a task.
  if (input.taskId && (await states.get(key)?.catch(() => undefined))?.taskId !== input.taskId) states.delete(key)
  const st = await state(key)
  if (input.pr) st.pr = { number: input.pr.number, url: input.pr.url }
  return getReview(key)
}

/** M1: review a GitHub PR. The repo must be a local clone with the GitHub remote as origin. */
export async function openPull(input: { repo: string; number: number }, host?: GitHost): Promise<Review> {
  host ??= (await import('./github.ts')).host
  const n = Number(input.number)
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'PR number must be a positive integer')
  const repo = await repos.add({ path: input.repo })
  if (!repo.github) throw new HttpError(400, `no GitHub repo known for ${repo.path}: set it on the repo first`)
  const pr = await host.getPull(repo.github, n)
  const ref = await git.fetchPull(repo.path, n, env.github.token)
  await git.fetchBranch(repo.path, pr.baseRef, env.github.token)
  const base = (await git.tryResolve(repo.path, `refs/remotes/origin/${pr.baseRef}`)) ? `origin/${pr.baseRef}` : pr.baseRef
  const r = await openReview({ repo: repo.path, base, head: ref, pr: { number: n, url: pr.url } })
  // The PR description is the only spec an outside PR has (SPEC §6.3 Ask context).
  db.cacheSet(`pr:${r.key}`, { title: pr.title, body: pr.body })
  const st = await state(r.key)
  st.intentExtra = prIntent(r.key)
  return r
}

function prIntent(key: string): string | undefined {
  const pr = db.cacheGet<{ title: string; body: string }>(`pr:${key}`)
  return pr ? `Pull request: ${pr.title}\n${pr.body}`.trim() : undefined
}

interface ReviewRow { key: string; repo: string; base: string; head: string; base_sha: string; head_sha: string; task_id: number | null; pr_number: number | null; pr_url: string | null }

function state(key: string): Promise<State> {
  let p = states.get(key)
  if (!p) {
    const row = db.get<ReviewRow>('SELECT * FROM reviews WHERE key = ?', key)
    if (!row) throw new HttpError(404, 'review not found')
    p = build(row)
    states.set(key, p)
    p.catch(() => states.delete(key))
    while (states.size > MAX_STATES) states.delete(states.keys().next().value!)
  }
  return p
}

async function build(row: ReviewRow): Promise<State> {
  const repo = row.repo
  const ref = { repo, base: row.base, head: row.head }
  const { base_sha: baseSha, head_sha: headSha } = row
  const [names, commits, tree, cfg] = await Promise.all([
    git.changedFiles(repo, baseSha, headSha),
    git.commits(repo, baseSha, headSha),
    git.listTree(repo, headSha),
    repos.config(repo),
  ])
  // Build output stays out of the AI's diff, the notes and the index. The base commit says which files those are:
  // a change can't take its own files out of the review. A rule for important files wins.
  const marked = await git.generatedPaths(repo, baseSha, [...new Set([...tree, ...names.map((n) => n.path)])])
  const generated = new Set([...marked].filter((p) => !ruledImportant(p, cfg)))
  const diffs = splitDiff(await git.unifiedDiff(repo, baseSha, headSha))
  for (const p of generated) diffs.delete(p)
  const index = new SymbolIndex()
  // Changed files first, so the cap never drops the files under review.
  const changedPaths = new Set(names.map((n) => n.path))
  const code = tree.filter((p) => !['text', 'yaml'].includes(languageOf(p)) && !p.includes('node_modules/') && !generated.has(p))
  const codeFiles = [...code.filter((p) => changedPaths.has(p)), ...code.filter((p) => !changedPaths.has(p))].slice(0, 4000)
  for (const [p, c] of await git.readMany(repo, headSha, codeFiles)) index.add(p, c)

  const files: State['files'] = []
  const blocks: State['blocks'] = new Map()
  for (const n of names) {
    const gen = generated.has(n.path)
    const { addedLines, removed } = await git.lineChanges(repo, baseSha, headSha, n.path, n.oldPath, gen)
    const deletions = removed.reduce((s, b) => s + b.lines.length, 0)
    files.push({ path: n.path, oldPath: n.oldPath, status: n.status, language: languageOf(n.path),
      additions: addedLines.length, deletions, ruleClass: classify(n.path, cfg).class, ...(gen ? { generated: true } : {}) })
    if (!gen && (n.status === 'modified' || n.status === 'renamed')) blocks.set(n.path, parseBlocks(diffs.get(n.path) ?? ''))
  }
  const st: State = {
    key: row.key, ref, baseSha, headSha, commits, files, cfg, index, diffs, blocks,
    taskId: row.task_id ?? undefined, pr: row.pr_number ? { number: row.pr_number, url: row.pr_url ?? '' } : undefined,
    asked: NOTHING, askStatus: 'pending', askReady: Promise.resolve(),
    aiStatus: 'pending', notesStatus: 'pending', scopeStatus: 'off',
  }
  st.intentExtra = st.taskId ? taskContext?.(st.taskId) : prIntent(row.key)
  st.askReady = findAsked({ repo, baseSha, headSha, taskId: st.taskId, files: files.filter((f) => !f.generated).map((f) => {
    const own = parseBlocks(diffs.get(f.path) ?? '')
    // A new or deleted file is one change.
    const one = { id: 'B1', added: own.flatMap((b) => b.added), removed: own.flatMap((b) => b.removed) }
    return { path: f.path, status: f.status, blocks: blocks.get(f.path) ?? [one] }
  }) }).then((asked) => {
    st.asked = asked
    st.askStatus = 'done'
    if (asked.prompts.length) st.scopeStatus = 'pending'
  })
  void runPasses(st)
  return st
}

const ruledImportant = (path: string, cfg: FactoryConfig) => {
  const rule = classify(path, cfg)
  return rule.source === 'rule' && rule.class === 'important'
}

// ---------------------------------------------------------------- read

function mustReview(f: ChangedFile, gate: FactoryConfig['gates']['code_review']): boolean {
  return gate === 'all' || (gate === 'important_only' && f.class === 'important')
}

export async function getReview(key: string): Promise<Review> {
  const st = await state(key)
  // factory.yaml may have been edited since the review was built: classify with the current rules.
  st.cfg = await repos.config(st.ref.repo)
  return assemble(st)
}

/** What the page shows. The passes use it too: they start before the review is registered. */
function assemble(st: State): Review {
  const { key } = st
  const scope = db.cacheGet<ScopeAnswer>(scopeKey(st))
  const ov = db.cacheGet<Overview>(`overview:${key}`)
  const rows = db.all<{ path: string; class_override: 'important' | 'boring' | null; reviewed: number }>(
    'SELECT path, class_override, reviewed FROM review_files WHERE review_key = ?', key)
  const fs = new Map(rows.map((r) => [r.path, r]))
  const files: ChangedFile[] = st.files.map((f) => {
    const ai = ov?.files.find((x) => x.path === f.path)
    const rule = classify(f.path, st.cfg)
    let cls = rule.class
    let source: ChangedFile['classSource'] = rule.source
    // The AI didn't see a generated file, so it can't judge it.
    const risky = !!ai?.risky && !f.generated
    if (f.generated && !ruledImportant(f.path, st.cfg)) {
      cls = 'boring'
      source = 'generated'
    }
    if (risky && st.cfg.importance.ai_flags && cls === 'boring') {
      cls = 'important'
      source = 'ai'
    }
    const s = fs.get(f.path)
    if (s?.class_override && s.class_override !== cls) {
      cls = s.class_override
      source = 'human'
    }
    return { ...f, ruleClass: rule.class, class: cls, classSource: source, aiReason: risky ? ai.reason : undefined,
      summary: ai?.summary, why: ai?.why || db.cacheGet<string>(whyKey(key, f.path)), notes: fileNotes(st, f.path),
      blockCount: st.blocks.get(f.path)?.length ?? 0, reviewed: !!s?.reviewed, ask: fileAsk(st, f.path, scope) }
  })
  const appr = db.get<{ decision: Decision; at: string; comment: string | null }>(
    'SELECT decision, at, comment FROM approvals WHERE review_key = ? ORDER BY id DESC LIMIT 1', key)
  return {
    key, ref: st.ref, baseSha: st.baseSha, headSha: st.headSha, taskId: st.taskId, discussionId: discussionOf(key), pr: st.pr, commits: st.commits, files,
    overview: ov ? { overall: ov.overall, boringSummary: ov.boringSummary } : undefined,
    aiStatus: ov ? 'done' : st.aiStatus, aiError: st.aiError, notesStatus: st.notesStatus, notesError: st.notesError,
    prompts: st.asked.prompts, promptSource: st.taskId ? 'task' : 'logs', askStatus: st.askStatus, scopeStatus: scope ? 'done' : st.scopeStatus,
    gate: st.cfg.gates.code_review,
    approval: appr ? { decision: appr.decision, at: appr.at, comment: appr.comment ?? undefined } : undefined,
  }
}

export function recent() {
  return db.all<{ repo: string; base: string; head: string; at: string; task_id: number | null; pr_number: number | null }>(
    'SELECT repo, base, head, created_at AS at, task_id, pr_number FROM reviews ORDER BY created_at DESC LIMIT 10')
}

/** Every file gets a share of the budget, so files late in a big diff are still judged. */
export function diffForPrompt(diff: string, max: number): string {
  if (diff.length <= max) return diff
  const parts = diff.split(/^(?=diff --git )/m)
  const share = Math.max(1500, Math.floor(max / parts.length))
  return parts.map((p) => (p.length > share ? `${p.slice(0, share)}\n… (diff of this file cut, ${p.length - share} more characters)\n` : p)).join('')
}

function intent(st: State): string {
  const commits = st.commits.map((c) => `- ${c.subject}${c.body ? `\n  ${c.body.replace(/\n/g, '\n  ')}` : ''}`).join('\n') || '(no commit messages)'
  const asked = askedText(st.asked)
  return [st.intentExtra, st.intentExtra || asked ? `Commits:\n${commits}` : commits,
    asked && `What the human asked their coding agent, in order (the strongest sign of intent):\n${asked}`].filter(Boolean).join('\n\n')
}

/** The repo's own prompts, as they are now. */
const ownPrompts = (st: State) => prompts.read(st.ref.repo).set

/** AI calls for a review use the repo's default agent. Background passes go through the queue too. */
function background<T>(st: State, req: AgentRequest) {
  const provider = st.cfg.agents.default
  return schedule({ priority: 'background', provider, maxParallel: st.cfg.limits.max_parallel_runs + 1,
    reserve: st.cfg.limits.reserve_for_review, start: () => providers[provider].run<T>(req) })
}

// ---------------------------------------------------------------- AI passes

const runPasses = (st: State) => serial(`passes:${st.key}`, async () => {
  // What was asked is part of the intent the AI works from.
  await st.askReady
  await runOverview(st)
  // The overview decides which files are important, and notes are written for those.
  await runNotes(st)
  await runScope(st)
})

async function runOverview(st: State) {
  if (db.cacheGet(`overview:${st.key}`)) return
  try {
    const { data } = await background<Overview>(st, {
      model: 'fast', modelName: st.cfg.models.fast, tools: 'none', cwd: st.ref.repo,
      prompt: prompts.text(ownPrompts(st), 'overview', {
        intent: intent(st), diff: diffForPrompt([...st.diffs.values()].join('\n'), MAX_DIFF),
        files: st.files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions}, ${f.generated
          ? 'generated build output, not in the diff: summarize it as rebuilt output, never risky' : `rule: ${f.ruleClass}`})`).join('\n'),
      }),
      schema: OVERVIEW_SCHEMA,
    })
    for (const f of data.files) {
      if (Array.isArray(f.points) && f.points.length && st.files.some((x) => x.path === f.path && x.status === 'added' && !x.generated)) saveBehaviors(st, f.path, f.points)
    }
    db.cacheSet(`overview:${st.key}`, data)
    st.aiStatus = 'done'
    st.aiError = undefined
  } catch (e) {
    st.aiStatus = 'error'
    st.aiError = (e as Error).message
    console.error('[overview]', (e as Error).message)
  }
}

const editedDiff = (st: State, path: string) => `File ${path}:\n${fence(numberBlocks(st.diffs.get(path) ?? ''))}`

/** One AI call that explains the edits of the important files. */
async function runNotes(st: State) {
  if (db.cacheGet(notedKey(st.key))) return void (st.notesStatus = 'done')
  if (st.aiStatus === 'error') {
    st.notesStatus = 'error'
    st.notesError = st.aiError
    return
  }
  let room = MAX_DIFF
  const todo = assemble(st).files
    .filter((f) => f.class === 'important' && f.blockCount > 0 && !f.notes)
    .sort((a, b) => Number(!!b.aiReason) - Number(!!a.aiReason))
    .map((f) => ({ path: f.path, diff: editedDiff(st, f.path) }))
    // What doesn't fit can be asked for on the file.
    .filter((d) => d.diff.length <= room && (room -= d.diff.length, true))
  try {
    if (todo.length) {
      const { data } = await background<NotesAnswer>(st, {
        model: 'fast', modelName: st.cfg.models.fast, tools: 'none', cwd: st.ref.repo, schema: NOTES_SCHEMA,
        prompt: prompts.text(ownPrompts(st), 'notes', { intent: intent(st), diffs: todo.map((d) => d.diff).join('\n\n') }),
      })
      saveNotes(st, data, todo.map((d) => d.path))
    }
    db.cacheSet(notedKey(st.key), true)
    st.notesStatus = 'done'
    st.notesError = undefined
  } catch (e) {
    st.notesStatus = 'error'
    st.notesError = (e as Error).message
    console.error('[notes]', (e as Error).message)
  }
}

/** One AI call: does each file's change do what was asked, or something nobody asked for? */
async function runScope(st: State) {
  if (st.scopeStatus === 'off') return
  if (db.cacheGet(scopeKey(st))) return void (st.scopeStatus = 'done')
  let room = 80_000
  const files = assemble(st).files.filter((f) => f.ask).map((f) => {
    const diff = (st.diffs.get(f.path) ?? '').slice(0, 6000)
    const fits = diff.length <= room && (room -= diff.length, true)
    return `File ${f.path} (${f.status}). Written by: ${f.ask!.prompts.join(', ') || 'none'}.${f.summary ? ` Summary: ${f.summary}` : ''}\n${
      fits ? fence(diff) : '(diff left out: too long)'}`
  })
  try {
    const { data } = await background<ScopeAnswer>(st, {
      model: 'fast', modelName: st.cfg.models.fast, tools: 'none', cwd: st.ref.repo, schema: SCOPE_SCHEMA,
      prompt: prompts.text(ownPrompts(st), 'scope', { asked: askedText(st.asked), files: files.join('\n\n'),
        spec: st.taskId && st.intentExtra ? `The spec they approved, which counts as asked:\n${st.intentExtra}` : '' }),
    })
    db.cacheSet(scopeKey(st), { files: data.files.filter((x) => st.asked.files.has(x.path)) } satisfies ScopeAnswer)
    st.scopeStatus = 'done'
  } catch (e) {
    st.scopeStatus = 'error'
    console.error('[scope]', (e as Error).message)
  }
}

export async function retryAi(key: string) {
  const st = await state(key)
  const failed = [st.aiStatus, st.notesStatus, st.scopeStatus].includes('error')
  if (st.aiStatus === 'error') st.aiStatus = 'pending'
  if (st.notesStatus === 'error') st.notesStatus = 'pending'
  if (st.scopeStatus === 'error') st.scopeStatus = 'pending'
  // A pass that worked has its answer saved and does nothing.
  if (failed) void runPasses(st)
  return getReview(key)
}

// ---------------------------------------------------------------- one file: view, why, notes

function changedFile(st: State, path: unknown) {
  const f = st.files.find((x) => x.path === path)
  if (!f) throw new HttpError(400, `not a changed file: ${path}`)
  return f
}

export async function fileView(key: string, path: string): Promise<FileView> {
  const st = await state(key)
  const f = st.files.find((x) => x.path === path) ??
    (st.index.files.has(path) ? { path, status: 'unchanged' as const, language: languageOf(path) } : undefined)
  if (!f) throw new HttpError(404, `file not found at head: ${path}`)
  if (f.status === 'deleted') {
    const old = (await git.fileAt(st.ref.repo, st.baseSha, path)) ?? ''
    return { path, language: f.language, content: '', addedLines: [], removed: [{ beforeLine: 1, lines: old.split('\n') }], blocks: [] }
  }
  const content = st.index.files.get(path) ?? (await git.fileAt(st.ref.repo, st.headSha, path)) ?? ''
  if (content.includes('\0')) return { path, language: 'text', content: '', addedLines: [], removed: [], blocks: [], binary: true }
  const { addedLines, removed } = f.status === 'unchanged'
    ? { addedLines: [], removed: [] }
    : await git.lineChanges(st.ref.repo, st.baseSha, st.headSha, path, 'oldPath' in f ? f.oldPath : undefined, 'generated' in f && f.generated)
  const blocks = (st.blocks.get(path) ?? []).map(({ id, startLine, endLine }) => ({ id, startLine, endLine }))
  return { path, language: f.language, content, addedLines, removed, blocks }
}

/** Why the change needed this file: from the overview when it says so, else asked now. */
export async function why(key: string, path: string): Promise<{ why: string }> {
  const st = await state(key)
  const f = changedFile(st, path)
  const known = assemble(st).files.find((x) => x.path === path)?.why
  if (known) return { why: known }
  return once(whyKey(key, path), async () => {
    await st.askReady
    const verb = { added: 'created', modified: 'changed', deleted: 'deleted', renamed: 'renamed' }[f.status]
    const r = await interactive(st.cfg.agents.default, {
      model: 'fast', modelName: st.cfg.models.fast, tools: 'none', cwd: st.ref.repo,
      prompt: prompts.text(ownPrompts(st), 'why', { file: path, verb, intent: intent(st), files: st.files.map((x) => x.path).join(', '),
        diff: (st.diffs.get(path) ?? '(generated build output)').slice(0, 30_000) }),
    })
    const text = r.text.trim()
    if (!text) throw new Error('the AI returned an empty answer. Try again.')
    db.cacheSet(whyKey(key, path), text)
    return { why: text }
  })
}

/** Explain one file's edits, or a new file's key behaviors, on request. */
export async function explain(key: string, path: string): Promise<{ notes: FileNotes }> {
  const st = await state(key)
  const f = changedFile(st, path)
  const isNew = f.status === 'added'
  if (f.generated || !(isNew || st.blocks.get(path)?.length)) throw new HttpError(400, `nothing to explain in ${path}`)
  return once(`explain:${key}:${path}`, async () => {
    await st.askReady
    const req = { model: 'fast', modelName: st.cfg.models.fast, tools: 'none', cwd: st.ref.repo } as const
    if (isNew) {
      const { data } = await interactive<{ notes: unknown }>(st.cfg.agents.default, { ...req, schema: BEHAVIORS_SCHEMA,
        prompt: prompts.text(ownPrompts(st), 'behaviors', { intent: intent(st), diff: `File ${path}:\n${fence((st.diffs.get(path) ?? '').slice(0, MAX_DIFF))}` }) })
      saveBehaviors(st, path, data.notes)
    } else {
      const { data } = await interactive<NotesAnswer>(st.cfg.agents.default, { ...req, schema: NOTES_SCHEMA,
        prompt: prompts.text(ownPrompts(st), 'notes', { intent: intent(st), diffs: editedDiff(st, path).slice(0, MAX_DIFF) }) })
      // Only one file was asked about, so a path the AI misspelled can't mean another one.
      const own = (list: unknown) => (Array.isArray(list) ? list.map((x) => ({ ...x, file: path })) : [])
      saveNotes(st, { notes: own(data.notes), skipped: own(data.skipped) }, [path])
    }
    const notes = fileNotes(st, path)
    if (!notes) throw new Error('the AI returned no explanation. Try again.')
    return { notes }
  })
}

// ---------------------------------------------------------------- Ask and flow

/** Detached checkout of the head commit so agents with read tools see the right code. */
function readWorktree(st: State): Promise<string> {
  const dir = resolve(env.worktreeDir, `review-${st.headSha.slice(0, 12)}`)
  return once(`worktree:${dir}`, async () => {
    if (!existsSync(dir)) {
      mkdirSync(env.worktreeDir, { recursive: true })
      await git.addDetachedWorktree(st.ref.repo, dir, st.headSha)
    }
    return dir
  })
}

interface ThreadRow { id: number; file: string; symbol: string; blocks: string | null; session_id: string | null; messages: string; updated_at: string }
const toThread = (r: ThreadRow): AskThread => ({ id: r.id, file: r.file, symbol: r.symbol, blocks: r.blocks ? JSON.parse(r.blocks) : undefined, messages: JSON.parse(r.messages), updatedAt: r.updated_at })

export async function listThreads(key: string): Promise<AskThread[]> {
  await state(key)
  return db.all<ThreadRow>('SELECT * FROM ask_threads WHERE review_key = ? ORDER BY updated_at DESC', key).map(toThread)
}

export async function ask(key: string, input: AskTarget & { threadId?: number; question: string }): Promise<AskThread> {
  if (typeof input.question !== 'string' || !input.question.trim()) throw new HttpError(400, 'question is required')
  if (typeof input.file !== 'string' || typeof input.symbol !== 'string') throw new HttpError(400, 'file and symbol are required')
  const st = await state(key)
  if (input.blocks !== undefined) {
    const known = st.blocks.get(input.file) ?? []
    if (!Array.isArray(input.blocks) || !input.blocks.length || !input.blocks.every((id) => known.some((b) => b.id === id)))
      throw new HttpError(400, `no such change in ${input.file}`)
  }
  const id = input.threadId ?? db.run('INSERT INTO ask_threads (review_key, file, symbol, blocks, messages, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    key, input.file, input.symbol, input.blocks ? JSON.stringify(input.blocks) : null, '[]', db.now())
  // Two questions on one thread (phone and laptop) run one after another: both answers are kept.
  return serial(`thread:${id}`, () => askInThread(st, key, id, input.question))
}

const defList = (defs: Def[]) => defs.map((d) => `- ${d.file}:${d.startLine} ${d.name}`).join('\n') || '(none found)'

/** What the first question on a thread is about, in words, with the code and explanations that go with it. */
function askAbout(st: State, t: AskTarget): Record<string, string> {
  const parts: string[] = []
  let subject = `the file ${t.file}`
  let where = ''
  let defs: Def[] = []
  const blocks = (st.blocks.get(t.file) ?? []).filter((b) => t.blocks?.includes(b.id))
  if (blocks.length) {
    const at = blocks.map((b) => (b.endLine < b.startLine ? `before line ${b.startLine}` : `lines ${b.startLine}-${b.endLine}`)).join(', ')
    const note = fileNotes(st, t.file)?.notes.find((n) => n.blocks.some((id) => t.blocks!.includes(id)))
    subject = `one change in ${t.file} (${at})${note ? `: "${note.title}"` : ''}`
    where = ` (${at})`
    parts.push(`The change:\n${blocks.map((b) => [...b.removed.map((l) => `-${l}`), ...b.added.map((l) => `+${l}`)].join('\n')).join('\n…\n').slice(0, 12_000)}`)
    if (note) parts.push(`What the reviewer was told about it: ${note.text}`)
    // The smallest function around each block.
    const inFile = [...st.index.byName.values()].flat().filter((d) => d.file === t.file)
    const around = blocks.map((b) => inFile.filter((d) => d.startLine <= b.startLine && d.endLine >= b.startLine)
      .sort((x, y) => (x.endLine - x.startLine) - (y.endLine - y.startLine))[0])
    defs = [...new Set(around)].filter(Boolean).slice(0, 3)
  } else if (t.symbol) {
    const d = st.index.find(t.symbol, t.file)
    subject = `\`${t.symbol}\` in ${t.file}`
    if (d) {
      where = ` (${d.file}:${d.startLine}-${d.endLine})`
      defs = [d]
    }
  } else {
    const known = assemble(st).files.find((f) => f.path === t.file)?.why
    if (known) parts.push(`What the reviewer was told about it: ${known}`)
  }
  const code = (d: Def) => fence(st.index.body(d).slice(0, 12_000))
  for (const d of defs) parts.push(`Code of ${d.name} (${d.file}:${d.startLine}-${d.endLine}):\n${code(d)}\n\nCallers:\n${defList(st.index.callers(d.name))}\n\nCallees:\n${defList(st.index.callees(d))}`)
  const diff = (st.diffs.get(t.file) ?? '').slice(0, 20_000)
  if (!diff) parts.push(`Code of the file:\n${fence((st.index.files.get(t.file) ?? '(not text)').slice(0, 20_000))}`)
  return { subject, about: parts.join('\n\n'), diff: diff || '(not in the diff)', file: t.file, symbol: t.symbol || t.file, where,
    // For a repo's own copy of the prompt from before `about`.
    code: defs.map((d) => st.index.body(d)).join('\n…\n').slice(0, 12_000), callers: defList(defs[0] ? st.index.callers(defs[0].name) : []),
    callees: defList(defs[0] ? st.index.callees(defs[0]) : []) }
}

async function askInThread(st: State, key: string, id: number, question: string): Promise<AskThread> {
  const row = db.get<ThreadRow>('SELECT * FROM ask_threads WHERE id = ? AND review_key = ?', id, key)
  if (!row) throw new HttpError(404, 'thread not found')
  const messages = [...JSON.parse(row.messages), { role: 'user' as const, text: question, at: db.now() }]
  const save = (sessionId?: string) => db.run('UPDATE ask_threads SET messages = ?, session_id = COALESCE(?, session_id), updated_at = ? WHERE id = ?',
    JSON.stringify(messages), sessionId ?? null, db.now(), id)
  save()

  await st.askReady
  const first = prompts.fill(ownPrompts(st), 'ask', { question, intent: intent(st), ...askAbout(st, toThread(row)) })
  try {
    const r = await interactive(st.cfg.agents.default, {
      tools: 'read', cwd: await readWorktree(st), persist: true, resume: row.session_id ?? undefined,
      system: first.system,
      prompt: row.session_id ? question : first.prompt,
      modelName: defaultModel(st.cfg, st.cfg.agents.default),
    })
    messages.push({ role: 'assistant', text: r.text, at: db.now() })
    save(r.sessionId)
  } catch (e) {
    messages.push({ role: 'assistant', text: `⚠ ${(e as Error).message}`, at: db.now() })
    save()
  }
  return toThread(db.get<ThreadRow>('SELECT * FROM ask_threads WHERE id = ?', id)!)
}

export async function listFlows(key: string): Promise<Flow[]> {
  await state(key)
  return db.all<{ id: number; question: string; steps: string; at: string }>('SELECT * FROM flows WHERE review_key = ? ORDER BY id DESC', key)
    .map((r) => ({ id: r.id, question: r.question, steps: JSON.parse(r.steps) as FlowStep[], at: r.at }))
}

/** Check each cited step against code intel (SPEC §6.4). */
export function verifySteps(index: SymbolIndex, raw: { text: string; file: string; symbol: string }[]): FlowStep[] {
  const steps: FlowStep[] = []
  const path: Def[] = [] // verified symbols so far: the call stack we can return to
  const files: string[] = [] // files of earlier steps: their top-level code can call later steps
  for (const [i, s] of raw.entries()) {
    const name = s.symbol.replace(/\(.*$/, '').split(/\.|::/).pop()!.trim()
    const file = s.file.replace(/^\.?\//, '').replace(/:\d+$/, '')
    const here = index.byName.get(name)?.find((d) => d.file === file)
    const elsewhere = here ? undefined : index.find(name)
    const exists = !!here
    // Reachable: first step, a return to an earlier step, or called by an earlier step.
    const reachable = i === 0 || (!!here && (path.some((d) => d === here || index.calls(d, name)) || files.some((f) => index.fileCalls(f, name))))
    let note: string | undefined
    if (!exists) note = elsewhere ? `\`${name}\` is defined in ${elsewhere.file}, not ${file}` : `\`${name}\` not found in ${file}`
    else if (!reachable) note = `no earlier step calls \`${name}\``
    steps.push({ n: i + 1, text: s.text, file, symbol: name, exists, reachable, verified: exists && reachable, line: here?.startLine, note })
    if (here && reachable) path.push(here)
    // An entry step (the first) or a verified step's file can call later steps from its top level.
    if (index.files.has(file) && (i === 0 || (exists && reachable))) files.push(file)
  }
  return steps
}

export async function flow(key: string, question: string): Promise<Flow> {
  if (typeof question !== 'string' || !question.trim()) throw new HttpError(400, 'question is required')
  const st = await state(key)
  const { data } = await interactive<{ steps: { text: string; file: string; symbol: string }[] }>(st.cfg.agents.default, {
    tools: 'read', cwd: await readWorktree(st),
    ...prompts.fill(ownPrompts(st), 'flow', { question, intent: intent(st), files: st.files.map((f) => f.path).join(', ') }),
    modelName: defaultModel(st.cfg, st.cfg.agents.default),
    schema: {
      type: 'object', required: ['steps'],
      properties: { steps: { type: 'array', items: { type: 'object', required: ['text', 'file', 'symbol'],
        properties: { text: { type: 'string' }, file: { type: 'string' }, symbol: { type: 'string' } } } } },
    },
  })
  const steps = verifySteps(st.index, data.steps ?? [])
  const at = db.now()
  const id = db.run('INSERT INTO flows (review_key, question, steps, at) VALUES (?, ?, ?, ?)', key, question, JSON.stringify(steps), at)
  return { id, question, steps, at }
}

// ---------------------------------------------------------------- decisions

export async function setFile(key: string, input: { path: string; override?: 'important' | 'boring' | null; reviewed?: boolean }) {
  const st = await state(key)
  changedFile(st, input.path)
  if (input.override !== undefined && input.override !== null && !['important', 'boring'].includes(input.override)) throw new HttpError(400, 'override must be important, boring or null')
  db.run('INSERT OR IGNORE INTO review_files (review_key, path) VALUES (?, ?)', key, input.path)
  if (input.override !== undefined) db.run('UPDATE review_files SET class_override = ? WHERE review_key = ? AND path = ?', input.override, key, input.path)
  if (input.reviewed !== undefined) db.run('UPDATE review_files SET reviewed = ? WHERE review_key = ? AND path = ?', input.reviewed ? 1 : 0, key, input.path)
  return getReview(key)
}

// ---------------------------------------------------------------- change requests ("Fix this")

interface CommentRow { id: number; review_key: string; file: string; line: number | null; symbol: string | null; text: string; source: ReviewComment['source']; status: ReviewComment['status']; at: string }
const toComment = (r: CommentRow): ReviewComment => ({
  id: r.id, file: r.file, line: r.line ?? undefined, symbol: r.symbol ?? undefined, text: r.text, source: r.source, status: r.status, at: r.at,
})

export async function listComments(key: string): Promise<ReviewComment[]> {
  await state(key)
  return db.all<CommentRow>('SELECT * FROM review_comments WHERE review_key = ? ORDER BY id', key).map(toComment)
}

/** Open change requests, in the form the agent gets them. */
export function openComments(key: string): string[] {
  return db.all<CommentRow>("SELECT * FROM review_comments WHERE review_key = ? AND status = 'open' ORDER BY id", key)
    .map((c) => `- ${c.file}${c.line ? `:${c.line}` : ''}${c.symbol ? ` (${c.symbol})` : ''}: ${c.text}`)
}

export async function addComment(key: string, input: { file: string; line?: number; symbol?: string; text: string; source: ReviewComment['source'] }): Promise<ReviewComment> {
  const st = await state(key)
  if (typeof input.text !== 'string' || !input.text.trim()) throw new HttpError(400, 'say what should change')
  if (!['line', 'symbol', 'ask'].includes(input.source)) throw new HttpError(400, 'source must be line, symbol or ask')
  if (typeof input.file !== 'string' || !input.file) throw new HttpError(400, 'file is required')
  // Fixes may be about any file of the repo at this commit (Ask reaches unchanged files too).
  if (!st.files.some((f) => f.path === input.file) && !st.index.files.has(input.file)) throw new HttpError(400, `unknown file: ${input.file}`)
  const line = input.line === undefined || input.line === null ? null : Number(input.line)
  if (line !== null && (!Number.isInteger(line) || line < 1)) throw new HttpError(400, 'line must be a positive number')
  if (input.source === 'line' && line === null) throw new HttpError(400, 'a line comment needs a line')
  const symbol = typeof input.symbol === 'string' && input.symbol ? input.symbol.slice(0, 200) : null
  const id = db.run('INSERT INTO review_comments (review_key, file, line, symbol, text, source, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    key, input.file, line, symbol, input.text.trim().slice(0, 4000), input.source, db.now())
  return toComment(db.get<CommentRow>('SELECT * FROM review_comments WHERE id = ?', id)!)
}

export function deleteComment(key: string, id: number) {
  const r = db.get<CommentRow>('SELECT * FROM review_comments WHERE id = ? AND review_key = ?', id, key)
  if (!r) throw new HttpError(404, 'no such comment')
  if (r.status === 'sent') throw new HttpError(409, 'this fix was already sent to the agent')
  db.run('DELETE FROM review_comments WHERE id = ?', id)
}

function markCommentsSent(key: string) {
  db.run("UPDATE review_comments SET status = 'sent' WHERE review_key = ? AND status = 'open'", key)
}

export async function decide(key: string, decision: Decision, comment?: string) {
  if (decision !== 'approved' && decision !== 'changes_requested') throw new HttpError(400, 'decision must be approved or changes_requested')
  const r = await getReview(key)
  const open = openComments(key)
  if (decision === 'approved' && open.length) throw new HttpError(409, `you have ${open.length} open change request${open.length === 1 ? '' : 's'}: send them with Request changes, or remove them`)
  if (decision === 'approved') {
    // The AI may still raise a boring file to important (SPEC §7): wait for it before the gate counts files.
    if (r.aiStatus === 'pending' && r.gate === 'important_only' && (await state(key)).cfg.importance.ai_flags)
      throw new HttpError(409, 'the AI is still checking which files are important; try again in a moment')
    const pending = r.files.filter((f) => mustReview(f, r.gate) && !f.reviewed)
    if (pending.length) throw new HttpError(400, `review these files first: ${pending.map((f) => f.path).join(', ')}`)
  }
  // A task's decision moves the pipeline (push, PR); the approval is recorded only once that worked.
  // The record says what was asked for: the comment and the fixes that went with it.
  const said = [comment?.trim(), decision === 'changes_requested' && open.length ? open.join('\n') : ''].filter(Boolean).join('\n')
  if (r.taskId && onDecision) await onDecision(r.taskId, key, decision, comment)
  else if (r.discussionId && onDiscussionDecision) await onDiscussionDecision(r.discussionId, key, decision, said)
  if (decision === 'changes_requested') markCommentsSent(key)
  db.run('INSERT INTO approvals (task_id, review_key, gate, decision, comment, at) VALUES (?, ?, ?, ?, ?, ?)',
    r.taskId ?? null, key, 'code_review', decision, said || null, db.now())
  return getReview(key)
}

export async function branches(repo: string) {
  if (typeof repo !== 'string' || !repo) throw new HttpError(400, 'repo is required')
  const r = resolve(repo)
  if (!(await git.isRepo(r))) throw new HttpError(400, `not a git repo: ${r}`)
  return { branches: await git.listBranches(r), default: await git.defaultBranch(r) }
}
