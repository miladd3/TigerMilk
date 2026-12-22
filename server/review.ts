// M1 review (SPEC §6): diff → classify → AI overview + labels → hover / Ask / flow → approve.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as git from './git.ts'
import * as db from './db.ts'
import * as repos from './repos.ts'
import { env } from './env.ts'
import { HttpError } from './repos.ts'
import { classify } from './config.ts'
import { extractDefs, languageOf, sliceLines, SymbolIndex, type Def } from './codeintel.ts'
import { interactive, providers } from './agents/index.ts'
import { schedule } from './queue.ts'
import type { AgentRequest } from './agents/types.ts'
import type { GitHost } from './github.ts'
import type {
  AskThread, ChangeKind, ChangedFile, Decision, FactoryConfig, FileView, Flow, FlowStep, HoverInfo, Review, ReviewComment,
  ReviewRef, SymbolInfo, SymbolLabel,
} from '../shared/types.ts'

interface State {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  taskId?: number
  pr?: { number: number; url: string }
  commits: Review['commits']
  files: Omit<ChangedFile, 'class' | 'classSource' | 'reviewed' | 'summary' | 'aiReason'>[]
  cfg: FactoryConfig
  index: SymbolIndex
  diff: string
  /** Added/changed symbols per file. */
  changed: Map<string, SymbolInfo[]>
  aiStatus: Review['aiStatus']
  aiError?: string
  labelsStatus: Review['labelsStatus']
  /** Task spec, sent as context to Ask (SPEC §6.3). */
  intentExtra?: string
}

interface Overview {
  overall: string
  boringSummary: string
  files: { path: string; summary: string; risky: boolean; reason: string }[]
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
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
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
  const st = await state(key)
  if (input.taskId) st.taskId = input.taskId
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
  const [names, commits, diff, tree, cfg] = await Promise.all([
    git.changedFiles(repo, baseSha, headSha),
    git.commits(repo, baseSha, headSha),
    git.unifiedDiff(repo, baseSha, headSha),
    git.listTree(repo, headSha),
    repos.config(repo),
  ])
  const index = new SymbolIndex()
  // Changed files first, so the cap never drops the files under review.
  const changedPaths = new Set(names.map((n) => n.path))
  const code = tree.filter((p) => !['text', 'yaml'].includes(languageOf(p)) && !p.includes('node_modules/'))
  const codeFiles = [...code.filter((p) => changedPaths.has(p)), ...code.filter((p) => !changedPaths.has(p))].slice(0, 4000)
  for (const [p, c] of await git.readMany(repo, headSha, codeFiles)) index.add(p, c)

  const files: State['files'] = []
  const changed = new Map<string, SymbolInfo[]>()
  for (const n of names) {
    const { addedLines, removed } = await git.lineChanges(repo, baseSha, headSha, n.path, n.oldPath)
    const deletions = removed.reduce((s, b) => s + b.lines.length, 0)
    files.push({ path: n.path, oldPath: n.oldPath, status: n.status, language: languageOf(n.path),
      additions: addedLines.length, deletions, ruleClass: classify(n.path, cfg).class })
    if (n.status !== 'deleted') {
      const content = index.files.get(n.path) ?? (await git.fileAt(repo, headSha, n.path)) ?? ''
      const baseContent = n.status === 'added' ? '' : ((await git.fileAt(repo, baseSha, n.oldPath ?? n.path)) ?? '')
      changed.set(n.path, symbolChanges(n.path, content, baseContent, addedLines, removed).filter((s) => s.change !== 'used'))
    }
  }
  const st: State = {
    key: row.key, ref, baseSha, headSha, commits, files, cfg, index, diff, changed,
    taskId: row.task_id ?? undefined, pr: row.pr_number ? { number: row.pr_number, url: row.pr_url ?? '' } : undefined,
    aiStatus: 'pending', labelsStatus: 'pending',
  }
  st.intentExtra = st.taskId ? taskContext?.(st.taskId) : prIntent(row.key)
  void runOverview(st)
  void runLabels(st)
  return st
}

function symbolChanges(file: string, content: string, baseContent: string, added: number[], removed: { beforeLine: number }[]): SymbolInfo[] {
  const addedSet = new Set(added)
  const baseNames = new Set(extractDefs(file, baseContent).map((d) => d.name))
  return extractDefs(file, content).map((d) => {
    let change: ChangeKind = 'used'
    if (!baseNames.has(d.name)) change = 'added'
    else {
      for (let l = d.startLine; l <= d.endLine; l++) if (addedSet.has(l)) change = 'changed'
      if (removed.some((b) => b.beforeLine > d.startLine && b.beforeLine <= d.endLine)) change = 'changed'
    }
    return { name: d.name, kind: d.kind, file, startLine: d.startLine, endLine: d.endLine, change }
  })
}

// ---------------------------------------------------------------- read

function mustReview(f: ChangedFile, gate: FactoryConfig['gates']['code_review']): boolean {
  return gate === 'all' || (gate === 'important_only' && f.class === 'important')
}

export async function getReview(key: string): Promise<Review> {
  const st = await state(key)
  // factory.yaml may have been edited since the review was built: classify with the current rules.
  st.cfg = await repos.config(st.ref.repo)
  const ov = db.cacheGet<Overview>(`overview:${key}`)
  const rows = db.all<{ path: string; class_override: 'important' | 'boring' | null; reviewed: number }>(
    'SELECT path, class_override, reviewed FROM review_files WHERE review_key = ?', key)
  const fs = new Map(rows.map((r) => [r.path, r]))
  const files: ChangedFile[] = st.files.map((f) => {
    const ai = ov?.files.find((x) => x.path === f.path)
    const rule = classify(f.path, st.cfg)
    let cls = rule.class
    let source: ChangedFile['classSource'] = rule.source
    if (ai?.risky && st.cfg.importance.ai_flags && cls === 'boring') {
      cls = 'important'
      source = 'ai'
    }
    const s = fs.get(f.path)
    if (s?.class_override && s.class_override !== cls) {
      cls = s.class_override
      source = 'human'
    }
    return { ...f, ruleClass: rule.class, class: cls, classSource: source, aiReason: ai?.risky ? ai.reason : undefined,
      summary: ai?.summary, reviewed: !!s?.reviewed }
  })
  const appr = db.get<{ decision: Decision; at: string; comment: string | null }>(
    'SELECT decision, at, comment FROM approvals WHERE review_key = ? ORDER BY id DESC LIMIT 1', key)
  return {
    key, ref: st.ref, baseSha: st.baseSha, headSha: st.headSha, taskId: st.taskId, discussionId: discussionOf(key), pr: st.pr, commits: st.commits, files,
    overview: ov ? { overall: ov.overall, boringSummary: ov.boringSummary } : undefined,
    aiStatus: ov ? 'done' : st.aiStatus, aiError: st.aiError, labelsStatus: st.labelsStatus,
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
  return st.intentExtra ? `${st.intentExtra}\n\nCommits:\n${commits}` : commits
}

/** AI calls for a review use the repo's default agent. Background passes go through the queue too. */
function background<T>(st: State, req: AgentRequest) {
  const provider = st.cfg.agents.default
  return schedule({ priority: 'background', provider, maxParallel: st.cfg.limits.max_parallel_runs + 1,
    reserve: st.cfg.limits.reserve_for_review, start: () => providers[provider].run<T>(req) })
}

// ---------------------------------------------------------------- AI passes

async function runOverview(st: State) {
  if (db.cacheGet(`overview:${st.key}`)) return
  try {
    const { data } = await background<Overview>(st, {
      model: 'fast', tools: 'none', cwd: st.ref.repo,
      prompt: `You are helping a human review a code change. Be short and concrete, plain words.

Intent:
${intent(st)}

Changed files and the class given by the repo's rules:
${st.files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions}, rule: ${f.ruleClass})`).join('\n')}

Diff:
${diffForPrompt(st.diff, MAX_DIFF)}

Return:
- overall: 1-2 sentences on what this change does.
- boringSummary: one line summarizing all files classed boring, e.g. "added 3 DTOs, updated 2 tests".
- files: for EVERY changed file: summary (max 12 words), risky (true only if a reviewer must look: security/auth, money, data loss, public API change, behaviour change not described in the intent), reason (short, empty if not risky).`,
      schema: {
        type: 'object', required: ['overall', 'boringSummary', 'files'],
        properties: {
          overall: { type: 'string' }, boringSummary: { type: 'string' },
          files: { type: 'array', items: { type: 'object', required: ['path', 'summary', 'risky', 'reason'],
            properties: { path: { type: 'string' }, summary: { type: 'string' }, risky: { type: 'boolean' }, reason: { type: 'string' } } } },
        },
      },
    })
    db.cacheSet(`overview:${st.key}`, data)
    st.aiStatus = 'done'
  } catch (e) {
    st.aiStatus = 'error'
    st.aiError = (e as Error).message
    console.error('[overview]', (e as Error).message)
  }
}

/** Cache key of a label: symbol + content hash, so labels go stale when the code changes (SPEC §13). */
export function labelKey(file: string, name: string, body: string) {
  return `label:${file}:${name}:${hash(body)}`
}
const keyOf = (st: State, d: { file: string; name: string; startLine: number; endLine: number }) =>
  labelKey(d.file, d.name, sliceLines(st.index.files.get(d.file) ?? '', d.startLine, d.endLine))

/** Store labels the implementing agent wrote for symbols it touched (SPEC §6.3), keyed by the code at `sha`. */
export async function storeAgentLabels(repo: string, sha: string, labels: { file: string; symbol: string; word: string; sentence: string }[]) {
  const byFile = new Map<string, typeof labels>()
  for (const l of labels) byFile.set(l.file, [...(byFile.get(l.file) ?? []), l])
  for (const [file, ls] of byFile) {
    const content = await git.fileAt(repo, sha, file)
    if (content == null) continue
    const defs = extractDefs(file, content)
    for (const l of ls) {
      const d = defs.find((x) => x.name === l.symbol)
      if (!d || !l.word || !l.sentence) continue
      const label: SymbolLabel = { file, symbol: l.symbol, word: oneWord(l.word), sentence: l.sentence, change: 'changed', source: 'agent' }
      db.cacheSet(labelKey(file, d.name, sliceLines(content, d.startLine, d.endLine)), label)
    }
  }
}

const LABEL_SCHEMA = {
  type: 'object', required: ['labels'],
  properties: { labels: { type: 'array', items: { type: 'object', required: ['file', 'symbol', 'word', 'sentence'],
    properties: { file: { type: 'string' }, symbol: { type: 'string' }, word: { type: 'string' }, sentence: { type: 'string' } } } } },
}
const oneWord = (w: string) => w.trim().split(/\s+/)[0].toLowerCase()

export const LABEL_RULES = `For each symbol give:
- word: ONE lowercase verb or noun saying what it does (e.g. pays, validates, retries, config, dto).
- sentence: one plain sentence (max 20 words) on what it does. No filler, no "This function".`

/** Separate pass over the diff for symbols nobody labeled yet (SPEC §6.3 MVP note). */
async function runLabels(st: State) {
  const todo = [...st.changed.values()].flat().filter((s) => !db.cacheGet(keyOf(st, s)))
  if (todo.length === 0) return void (st.labelsStatus = 'done')
  try {
    for (let i = 0; i < todo.length; i += 60) {
      const batch = todo.slice(i, i + 60)
      const code = batch.map((s) =>
        `### ${s.file} :: ${s.name} (${s.kind}, ${s.change})\n${sliceLines(st.index.files.get(s.file) ?? '', s.startLine, Math.min(s.endLine, s.startLine + 60))}`).join('\n\n')
      const { data } = await background<{ labels: { file: string; symbol: string; word: string; sentence: string }[] }>(st, {
        model: 'fast', tools: 'none', cwd: st.ref.repo, schema: LABEL_SCHEMA,
        prompt: `Label symbols touched by a code change so a reviewer can skim it.\n\nIntent:\n${intent(st)}\n\n${LABEL_RULES}\n\nSymbols:\n\n${code}`,
      })
      for (const l of data.labels ?? []) {
        const s = batch.find((t) => t.file === l.file && t.name === l.symbol)
        if (s && l.word) db.cacheSet(keyOf(st, s), { ...l, word: oneWord(l.word), change: s.change, source: 'pass' } satisfies SymbolLabel)
      }
    }
    st.labelsStatus = 'done'
  } catch (e) {
    st.labelsStatus = 'error'
    console.error('[labels]', (e as Error).message)
  }
}

export async function retryAi(key: string) {
  const st = await state(key)
  if (st.aiStatus === 'error') { st.aiStatus = 'pending'; void runOverview(st) }
  if (st.labelsStatus === 'error') { st.labelsStatus = 'pending'; void runLabels(st) }
  return getReview(key)
}

// ---------------------------------------------------------------- file view and hover

export async function fileView(key: string, path: string): Promise<FileView> {
  const st = await state(key)
  const f = st.files.find((x) => x.path === path) ??
    (st.index.files.has(path) ? { path, status: 'unchanged' as const, language: languageOf(path) } : undefined)
  if (!f) throw new HttpError(404, `file not found at head: ${path}`)
  if (f.status === 'deleted') {
    const old = (await git.fileAt(st.ref.repo, st.baseSha, path)) ?? ''
    return { path, language: f.language, content: '', addedLines: [], removed: [{ beforeLine: 1, lines: old.split('\n') }], symbols: [], knownSymbols: [] }
  }
  const content = st.index.files.get(path) ?? (await git.fileAt(st.ref.repo, st.headSha, path)) ?? ''
  if (content.includes('\0')) return { path, language: 'text', content: '', addedLines: [], removed: [], symbols: [], knownSymbols: [], binary: true }
  const { addedLines, removed } = f.status === 'unchanged'
    ? { addedLines: [], removed: [] }
    : await git.lineChanges(st.ref.repo, st.baseSha, st.headSha, path, 'oldPath' in f ? f.oldPath : undefined)
  const changed = st.changed.get(path) ?? []
  const symbols: SymbolInfo[] = extractDefs(path, content).map((d) => ({
    name: d.name, kind: d.kind, file: path, startLine: d.startLine, endLine: d.endLine,
    change: changed.find((c) => c.name === d.name)?.change ?? 'used',
  }))
  const words = new Set(content.match(/[A-Za-z_$][\w$]{2,}/g) ?? [])
  const knownSymbols = [...words].filter((w) => st.index.byName.has(w))
  return { path, language: f.language, content, addedLines, removed, symbols, knownSymbols }
}

function changeOf(st: State, d: Def): ChangeKind {
  return st.changed.get(d.file)?.find((s) => s.name === d.name)?.change ?? 'used'
}

export async function hover(key: string, file: string, name: string, generate: boolean): Promise<HoverInfo | null> {
  const st = await state(key)
  const d = st.index.find(name, file)
  if (!d) return null
  const change = changeOf(st, d)
  const lk = keyOf(st, d)
  let label = db.cacheGet<SymbolLabel>(lk)
  if (!label && generate) {
    // Hovering over the same name from two places makes one AI call, not two.
    label = await once(lk, async () => {
      const { data } = await interactive<{ labels: { word: string; sentence: string }[] }>(st.cfg.agents.default, {
        model: 'fast', tools: 'none', cwd: st.ref.repo, schema: LABEL_SCHEMA,
        prompt: `${LABEL_RULES}\n\nLabel this one symbol (${d.kind} ${d.name} in ${d.file}):\n\n${st.index.body(d).slice(0, 8000)}`,
      })
      const l = data.labels?.[0]
      if (!l?.word) return undefined
      const made: SymbolLabel = { file: d.file, symbol: d.name, word: oneWord(l.word), sentence: l.sentence, change, source: 'on_demand' }
      db.cacheSet(lk, made)
      return made
    })
  }
  return { symbol: name, definedIn: { file: d.file, line: d.startLine }, change, label: label ? { ...label, change } : undefined }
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

function fileDiff(st: State, path: string): string {
  const parts = st.diff.split(/^(?=diff --git )/m)
  return parts.find((p) => p.startsWith(`diff --git a/`) && p.includes(` b/${path}\n`)) ?? ''
}

interface ThreadRow { id: number; file: string; symbol: string; session_id: string | null; messages: string; updated_at: string }
const toThread = (r: ThreadRow): AskThread => ({ id: r.id, file: r.file, symbol: r.symbol, messages: JSON.parse(r.messages), updatedAt: r.updated_at })

export async function listThreads(key: string): Promise<AskThread[]> {
  await state(key)
  return db.all<ThreadRow>('SELECT * FROM ask_threads WHERE review_key = ? ORDER BY updated_at DESC', key).map(toThread)
}

export async function ask(key: string, input: { threadId?: number; file: string; symbol: string; question: string }): Promise<AskThread> {
  if (typeof input.question !== 'string' || !input.question.trim()) throw new HttpError(400, 'question is required')
  if (typeof input.file !== 'string' || typeof input.symbol !== 'string') throw new HttpError(400, 'file and symbol are required')
  const st = await state(key)
  const id = input.threadId ?? db.run('INSERT INTO ask_threads (review_key, file, symbol, messages, updated_at) VALUES (?, ?, ?, ?, ?)',
    key, input.file, input.symbol, '[]', db.now())
  // Two questions on one thread (phone and laptop) run one after another: both answers are kept.
  return serial(`thread:${id}`, () => askInThread(st, key, id, input))
}

async function askInThread(st: State, key: string, id: number, input: { file: string; symbol: string; question: string }): Promise<AskThread> {
  const row = db.get<ThreadRow>('SELECT * FROM ask_threads WHERE id = ? AND review_key = ?', id, key)
  if (!row) throw new HttpError(404, 'thread not found')
  const messages = [...JSON.parse(row.messages), { role: 'user' as const, text: input.question, at: db.now() }]
  const save = (sessionId?: string) => db.run('UPDATE ask_threads SET messages = ?, session_id = COALESCE(?, session_id), updated_at = ? WHERE id = ?',
    JSON.stringify(messages), sessionId ?? null, db.now(), id)
  save()

  let prompt = input.question
  if (!row.session_id) {
    const d = st.index.find(input.symbol, input.file)
    const body = d ? st.index.body(d) : '(symbol not found by code intel)'
    const callers = d ? st.index.callers(d.name).map((c) => `- ${c.file}:${c.startLine} ${c.name}`).join('\n') : ''
    const callees = d ? st.index.callees(d).map((c) => `- ${c.file}:${c.startLine} ${c.name}`).join('\n') : ''
    prompt = `I'm reviewing a code change and have a question about \`${input.symbol}\` in ${input.file}.

Intent of the change:
${intent(st)}

Code of ${input.symbol}${d ? ` (${d.file}:${d.startLine}-${d.endLine})` : ''}:
\`\`\`
${body.slice(0, 12000)}
\`\`\`

Callers:
${callers || '(none found)'}

Callees:
${callees || '(none found)'}

Diff of this file:
${fileDiff(st, input.file).slice(0, 20000) || '(file unchanged)'}

Question: ${input.question}`
  }
  try {
    const r = await interactive(st.cfg.agents.default, {
      tools: 'read', cwd: await readWorktree(st), persist: true, resume: row.session_id ?? undefined,
      system: 'You answer a code reviewer. Be brief and concrete: plain words, short paragraphs or bullets, cite file:line. You can read the repo (it is checked out at the change). Never edit files.',
      prompt,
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
    system: 'You trace runtime flow through code for a reviewer. Read the code to be sure. Never edit files.',
    schema: {
      type: 'object', required: ['steps'],
      properties: { steps: { type: 'array', items: { type: 'object', required: ['text', 'file', 'symbol'],
        properties: { text: { type: 'string' }, file: { type: 'string' }, symbol: { type: 'string' } } } } },
    },
    prompt: `Question: ${question}

Answer as a short numbered path through the code (max 10 steps), in the order things run.
Rules:
- Every step cites file (repo-relative path) and symbol (the function/method/class name exactly as defined, no parentheses).
- Each step must be called by an earlier step's symbol, or be a return to an earlier step.
- text: one plain line, max 15 words, say what happens. No filler.
- Prefer the code as changed by this change.

Intent of the change:
${intent(st)}

Changed files: ${st.files.map((f) => f.path).join(', ')}`,
  })
  const steps = verifySteps(st.index, data.steps ?? [])
  const at = db.now()
  const id = db.run('INSERT INTO flows (review_key, question, steps, at) VALUES (?, ?, ?, ?)', key, question, JSON.stringify(steps), at)
  return { id, question, steps, at }
}

// ---------------------------------------------------------------- decisions

export async function setFile(key: string, input: { path: string; override?: 'important' | 'boring' | null; reviewed?: boolean }) {
  const st = await state(key)
  if (!st.files.some((f) => f.path === input.path)) throw new HttpError(400, `not a changed file: ${input.path}`)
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
  // Fixes may be about any file of the repo at this commit (Ask and hover reach unchanged files too).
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
