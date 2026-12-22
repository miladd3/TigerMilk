// Discussions (SPEC §6.5): talk freely to an agent about a repo, then open a pull request from the code it
// changed, or make a task for the pipeline. Each discussion has its own worktree and one agent session.
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as connect from './connect.ts'
import * as db from './db.ts'
import * as git from './git.ts'
import * as htmlcard from './htmlcard.ts'
import * as pipeline from './pipeline.ts'
import * as repos from './repos.ts'
import * as review from './review.ts'
import * as usage from './usage.ts'
import { env } from './env.ts'
import { emit } from './events.ts'
import { host } from './github.ts'
import { HttpError } from './repos.ts'
import { schedule } from './queue.ts'
import { interactive, providers } from './agents/index.ts'
import { LimitError } from './agents/types.ts'
import { SPEC_CHAT_PROMPT } from './spec.ts'
import { splitHtml, pageTitle } from '../shared/html.ts'
import type {
  Decision, Discussion, DiscussionChecks, DiscussionDetail, DiscussionMessage, DiscussionStatus, FactoryConfig, HandoffDraft,
  ProviderName, Repo, Task, TaskState,
} from '../shared/types.ts'

// ---------------------------------------------------------------- rows

interface Row {
  id: number; repo_id: number; title: string; agent: ProviderName; status: DiscussionStatus; base: string
  branch: string | null; worktree: string | null; session_id: string | null; limit_until: number | null
  pr_number: number | null; pr_url: string | null; pr_state: 'open' | 'merged' | 'closed' | null
  pushed_sha: string | null; review_key: string | null; checks: string | null; created_at: string; updated_at: string
  /** The chat about this task's spec: read only, in the repo itself, without a worktree. */
  task_id: number | null
}
interface MessageRow { id: number; role: DiscussionMessage['role']; text: string; answered: number; at: string }

function row(id: number): Row {
  const r = db.get<Row>('SELECT * FROM discussions WHERE id = ?', id)
  if (!r) throw new HttpError(404, `discussion ${id} not found`)
  return r
}
const messages = (id: number) => db.all<MessageRow>('SELECT * FROM discussion_messages WHERE discussion_id = ? ORDER BY id', id)

const toDiscussion = (r: Row): Discussion => ({
  id: r.id, repoId: r.repo_id, title: r.title, agent: r.agent, status: r.status, base: r.base, branch: r.branch ?? undefined,
  limitUntil: r.limit_until ?? undefined,
  pr: r.pr_number ? { number: r.pr_number, url: r.pr_url ?? '', state: r.pr_state ?? 'open' } : undefined,
  createdAt: r.created_at, updatedAt: r.updated_at,
})

const changed = (id: number) => emit({ type: 'discussion', discussionId: id })

function patch(id: number, p: Partial<Omit<Row, 'id'>>) {
  const keys = Object.keys(p)
  db.run(`UPDATE discussions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ...keys.map((k) => (p as Record<string, string | number | null>)[k]), db.now(), id)
  changed(id)
}

function add(id: number, role: MessageRow['role'], text: string) {
  const msg = db.run('INSERT INTO discussion_messages (discussion_id, role, text, answered, at) VALUES (?, ?, ?, ?, ?)', id, role, text, role === 'you' ? 0 : 1, db.now())
  if (role === 'agent') htmlcard.store(msg, text)
  changed(id)
}

/** One human action per discussion at a time (double clicks, two devices). */
const busy = new Set<number>()
async function exclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id)) throw new HttpError(409, 'another action on this discussion is still running')
  busy.add(id)
  try {
    return await fn()
  } finally {
    busy.delete(id)
  }
}

// ---------------------------------------------------------------- read

export function list(): Discussion[] {
  return db.all<Row>('SELECT * FROM discussions WHERE task_id IS NULL ORDER BY updated_at DESC').map(toDiscussion)
}

function prProblem(repo: Repo, cfg: FactoryConfig): string | undefined {
  if (cfg.git.host !== 'github') return 'factory.yaml says git.host is none, so there is nowhere to open a pull request.'
  if (!repo.github) return 'This repository is not on GitHub.'
  if (!env.github.token) return 'Connect GitHub first (Settings).'
}

/** Code that the pull request doesn't have yet. */
async function unpushed(r: Row): Promise<boolean> {
  if (!r.worktree || !existsSync(r.worktree)) return false
  if ((await git.status(r.worktree)).trim()) return true
  const head = await git.resolveSha(r.worktree, 'HEAD')
  return r.pushed_sha ? head !== r.pushed_sha : !(await git.isAncestor(r.worktree, head, r.base))
}

const approval = (key: string | null) =>
  key ? db.get<{ decision: Decision }>('SELECT decision FROM approvals WHERE review_key = ? ORDER BY id DESC LIMIT 1', key)?.decision : undefined

export async function detail(id: number): Promise<DiscussionDetail> {
  const r = row(id)
  const repo = repos.byId(r.repo_id)
  const cfg = await repos.config(repo.path)
  const l = live.get(id)
  return {
    ...toDiscussion(r), repo,
    messages: messages(id).map((m) => ({ id: m.id, at: m.at, role: m.role, parts: m.role === 'agent' ? htmlcard.parts(m.id, m.text) : [{ kind: 'text', text: m.text }] })),
    live: { block: l?.block ?? 0, text: l?.text ?? '' },
    changes: r.worktree && existsSync(r.worktree) ? await git.worktreeChanges(r.worktree, r.base) : [],
    unpushed: await unpushed(r),
    prProblem: prProblem(repo, cfg),
    checks: r.checks ? JSON.parse(r.checks) : undefined,
    reviewKey: r.review_key ?? undefined, approval: approval(r.review_key), reviewOff: cfg.gates.code_review === 'off',
    tasks: db.all<{ id: number; title: string; state: TaskState }>('SELECT id, title, state FROM tasks WHERE discussion_id = ? ORDER BY id', id),
  }
}

// ---------------------------------------------------------------- the reply being written

/** `sent`: how much of the text the browsers already have. */
const live = new Map<number, { block: number; text: string; sent: number; timer?: ReturnType<typeof setTimeout> }>()

function onDelta(id: number, text: string) {
  const l = live.get(id) ?? { block: 0, text: '', sent: 0 }
  live.set(id, l)
  l.text += text
  l.timer ??= setTimeout(() => {
    l.timer = undefined
    emit({ type: 'discussion_live', discussionId: id, block: l.block, at: l.sent, text: l.text.slice(l.sent) })
    l.sent = l.text.length
  }, 60)
}

/** The live text is over: it was saved as a message, or cut off. Returns what was there. */
function endLive(id: number): string {
  const l = live.get(id)
  if (!l) return ''
  clearTimeout(l.timer)
  live.set(id, { block: l.block + 1, text: '', sent: 0 })
  return l.text
}

/** Keep what the agent had written when it was cut off, without a half-written page. */
function saveCutOff(id: number) {
  let text = endLive(id)
  if (splitHtml(text, true).at(-1)?.kind === 'drawing') text = text.slice(0, text.lastIndexOf('```html'))
  if (text.trim()) add(id, 'agent', text.trim())
}

// ---------------------------------------------------------------- talking

const SYSTEM = `You are talking with the owner of this repository in a Factory discussion. Answer their question, look things up, try things out or change code, whatever they ask for. Be brief and concrete.
You work in the discussion's own git worktree, on its own branch. Stay inside it. Only change files when they ask for a change. Do not commit, push, switch branches or open pull requests: the owner does that with a button. Before you finish, stop anything you started in the background.
You can show an HTML page in your reply, as a card in the chat. Do it when they ask for a page, or when a diagram, chart or mock-up explains it better than text. Write the whole document in your reply, not in a file, as one block that starts with \`\`\`html on its own line, then <!doctype html>, and has a <title>. Rules for the page:
- One self-contained document with inline <style> and <script>. The card is about 700px wide, or 360px on a phone.
- The colors and fonts of the app are set as CSS variables, for light and dark: --bg, --surface, --text, --muted, --border, --accent, --red, --green, --yellow, --font, --mono. Use them, and leave the page background alone.
- Let the content set the height: no vh units. Don't repeat the title as a big heading.
To change a page, write the whole new page again. Show ordinary code samples as ordinary code blocks.`

const STEERED = 'They stopped you to send a message; it is the last one below and it takes priority. Continue with it in mind and do not redo finished work.'
const CONTINUE = 'You were interrupted before you finished answering. Continue where you stopped; do not redo finished work.'

/** The talk so far, for an agent that has no memory of it. Pages are named, not repeated. */
function transcript(list: MessageRow[], max = 30_000): string {
  const text = list.filter((m) => m.role === 'you' || m.role === 'agent').map((m) => {
    const said = splitHtml(m.text).map((p) => (p.kind === 'text' ? p.text : p.kind === 'html' ? `[showed a page: ${pageTitle(p.html)}]` : '')).join('\n')
    return `${m.role === 'you' ? 'Owner' : 'Agent'}: ${said}`
  }).join('\n\n')
  return text.length > max ? `…${text.slice(-max)}` : text
}

function promptFor(id: number, hasSession: boolean, note?: string): { prompt: string; upTo: number } {
  const all = messages(id)
  const open = all.filter((m) => m.role === 'you' && !m.answered)
  const before = all.filter((m) => m.answered)
  // A spec chat gets the spec at the start, and again when it changed since the last question.
  const taskId = row(id).task_id
  const spec = taskId ? pipeline.specForChat(taskId) : undefined
  const lastAsked = before.filter((m) => m.role === 'you').at(-1)?.at ?? ''
  return {
    upTo: open.at(-1)?.id ?? 0,
    prompt: [
      spec && (!hasSession || spec.at > lastAsked) ? `The spec as it is now:\n${spec.text}` : '',
      !hasSession && transcript(before) ? `The discussion so far:\n${transcript(before)}\n\nWhat they say now:` : '',
      note ?? '',
      open.map((m) => m.text).join('\n\n'),
    ].filter(Boolean).join('\n\n') || CONTINUE,
  }
}

interface Turn { abort: AbortController; steered?: boolean; started?: boolean }
const turns = new Map<number, Turn>()

async function ensureWorktree(id: number): Promise<string> {
  const r = row(id)
  if (r.worktree && existsSync(r.worktree)) return r.worktree
  const repo = repos.byId(r.repo_id)
  if (r.task_id) return repo.path
  await connect.refresh(repo, r.base)
  const slug = r.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '')
  const branch = r.branch ?? `${(await repos.config(repo.path)).git.branch_prefix}d${id}${slug && `-${slug}`}`
  const dir = resolve(env.worktreeDir, `discussion-${id}`)
  mkdirSync(env.worktreeDir, { recursive: true })
  await git.removeWorktree(repo.path, dir)
  await git.addWorktree(repo.path, dir, branch, r.base)
  patch(id, { branch, worktree: dir })
  return dir
}

/** Let the agent answer every open message. Never throws: problems end up in the discussion. */
async function answer(id: number, note?: string): Promise<void> {
  const me: Turn = { abort: new AbortController() }
  turns.set(id, me)
  const mine = () => turns.get(id) === me
  let again: string | true | undefined
  patch(id, { status: 'running', limit_until: null })
  try {
    await stopChecks(id)
    const cwd = await ensureWorktree(id)
    let upTo = 0
    await schedule({
      priority: 'discussion', provider: row(id).agent,
      start: async () => {
        if (!mine()) return
        me.started = true
        const r = row(id)
        const p = promptFor(id, !!r.session_id, note)
        upTo = p.upTo
        await providers[r.agent].run({
          cwd, persist: true, ...(r.task_id ? { tools: 'read', system: SPEC_CHAT_PROMPT } : { tools: 'discuss', system: SYSTEM }), prompt: p.prompt, resume: r.session_id ?? undefined, signal: me.abort.signal,
          onSession: (s) => { if (mine()) db.run('UPDATE discussions SET session_id = ? WHERE id = ?', s, id) },
          onDelta: (t) => { if (mine()) onDelta(id, t) },
          onLog: (kind, text) => {
            if (!mine()) return
            if (kind === 'text') endLive(id)
            add(id, kind === 'text' ? 'agent' : kind === 'tool' ? 'tool' : 'note', text.replaceAll(`${cwd}/`, ''))
          },
        })
      },
    })
    if (!mine()) return
    usage.succeeded(row(id).agent)
    db.run('UPDATE discussion_messages SET answered = 1 WHERE discussion_id = ? AND id <= ?', id, upTo)
    // A message that came in just as the agent finished gets its own answer.
    if (promptFor(id, true).upTo) again = true
    else patch(id, { status: 'idle' })
  } catch (e) {
    if (!mine()) return
    saveCutOff(id)
    const r = row(id)
    if (me.steered) again = STEERED
    else if (e instanceof LimitError) {
      const until = me.started ? usage.pause(r.agent, e.resetAt) : (e.resetAt ?? Date.now() + env.limitBackoffMs)
      patch(id, { status: 'waiting_limit', limit_until: until })
      resumeAt(id, until)
    } else if (r.session_id && /no rollout found|no conversation found|session.*not found|could not find session/i.test((e as Error).message)) {
      // The CLI no longer knows the session: start a new one with the talk so far.
      db.run('UPDATE discussions SET session_id = NULL WHERE id = ?', id)
      again = true
    } else {
      add(id, 'error', (e as Error).message)
      patch(id, { status: 'interrupted' })
    }
  } finally {
    if (mine()) {
      endLive(id)
      turns.delete(id)
    }
  }
  if (again) return answer(id, again === true ? undefined : again)
}

const timers = new Map<number, ReturnType<typeof setTimeout>>()
function resumeAt(id: number, at: number) {
  clearTimeout(timers.get(id))
  // setTimeout can't wait longer than ~24.8 days; re-arm in steps.
  timers.set(id, setTimeout(() => {
    timers.delete(id)
    if (db.get<Row>('SELECT * FROM discussions WHERE id = ?', id)?.status !== 'waiting_limit') return
    if (Date.now() < at) return resumeAt(id, at)
    void answer(id, CONTINUE)
  }, Math.min(Math.max(0, at - Date.now()), 2 ** 31 - 1)))
}

function checkText(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'type a message')
  return text.trim().slice(0, 50_000)
}

export async function create(input: { repoId: number; text: string; agent?: ProviderName }): Promise<Discussion> {
  const text = checkText(input.text)
  const repo = repos.byId(Number(input.repoId))
  const agent = input.agent ?? (await repos.config(repo.path)).agents.default
  if (!(agent in providers)) throw new HttpError(400, 'agent must be claude or codex')
  const first = text.split('\n')[0]
  const title = first.length > 80 ? `${first.slice(0, 77).replace(/\s+\S*$/, '')}…` : first
  const id = db.run('INSERT INTO discussions (repo_id, title, agent, status, base, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    repo.id, title, agent, 'idle', repo.defaultBranch, db.now(), db.now())
  add(id, 'you', text)
  void answer(id)
  return toDiscussion(row(id))
}

/** Ask something about a task's spec. The first question starts its chat. */
export async function askSpec(taskId: number, input: unknown): Promise<Discussion> {
  const text = checkText(input)
  pipeline.specForChat(taskId)
  const chat = specChat(taskId)
  if (chat) return send(chat, text)
  const t = await pipeline.detail(taskId)
  const agent = (await repos.config(t.repo.path)).agents.spec
  const id = specChat(taskId) ?? db.run('INSERT INTO discussions (repo_id, title, agent, status, base, created_at, updated_at, task_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    t.repoId, `Spec of #${taskId}`, agent, 'idle', t.base, db.now(), db.now(), taskId)
  emit({ type: 'task', taskId })
  return send(id, text)
}
const specChat = (taskId: number) => db.get<{ id: number }>('SELECT id FROM discussions WHERE task_id = ?', taskId)?.id

/** With its task goes the chat about its spec. */
export async function removeSpecChat(taskId: number) {
  const id = specChat(taskId)
  if (id) await remove(id)
}

pipeline.setSpecTalk((taskId, since) => {
  const id = specChat(taskId)
  return id ? transcript(messages(id).filter((m) => m.at > since), 12_000) : ''
})

/** A spec chat changes no code, so there is nothing to hand off. */
function notSpecChat(id: number) {
  if (row(id).task_id) throw new HttpError(409, 'this is the chat about a spec: approve the spec instead')
}

/** Say something. While the agent is answering, it is stopped and goes on with the message in mind. */
export function send(id: number, input: unknown): Promise<Discussion> {
  const text = checkText(input)
  if (busy.has(id)) throw new HttpError(409, 'wait until the pull request is ready')
  const r = row(id)
  add(id, 'you', text)
  const turn = turns.get(id)
  if (turn?.started) {
    turn.steered = true
    turn.abort.abort()
  } else if (!turn && r.status !== 'waiting_limit') void answer(id)
  return Promise.resolve(toDiscussion(row(id)))
}

export function stop(id: number): Discussion {
  const turn = turns.get(id)
  const r = row(id)
  if (!turn && r.status !== 'waiting_limit') return toDiscussion(r)
  turns.delete(id)
  clearTimeout(timers.get(id))
  turn?.abort.abort()
  saveCutOff(id)
  db.run('UPDATE discussion_messages SET answered = 1 WHERE discussion_id = ?', id)
  add(id, 'note', 'You stopped the agent')
  patch(id, { status: 'idle', limit_until: null })
  return toDiscussion(row(id))
}

/** Go on after an error or a restart. */
export function resume(id: number): Discussion {
  if (row(id).status !== 'interrupted' || turns.has(id)) throw new HttpError(409, 'there is nothing to continue')
  void answer(id, CONTINUE)
  return toDiscussion(row(id))
}

// ---------------------------------------------------------------- hand-off: pull request or task

const DRAFT_SCHEMA = { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } }

export async function draft(id: number, kind: unknown): Promise<HandoffDraft> {
  if (kind !== 'pr' && kind !== 'task') throw new HttpError(400, 'kind must be pr or task')
  notSpecChat(id)
  const r = row(id)
  const files = r.worktree && existsSync(r.worktree) ? await git.worktreeChanges(r.worktree, r.base) : []
  const ask = kind === 'pr'
    ? `Write the title and description of the pull request for the code changed in this discussion.
- title: what the change does, at most 70 characters.
- body: Markdown. What changed and why, in a few sentences or a short list. Only what the discussion and the file list support.`
    : `Write the task for a coding agent that will build what this discussion settled on. It has not seen the discussion and starts from the ${r.base} branch, without any code changed here.
- title: what to build, at most 70 characters.
- body: Markdown. The goal, the decisions made and why, what to leave out, and the files that matter. Short.`
  const { data } = await interactive<HandoffDraft>(r.agent, {
    cwd: repos.byId(r.repo_id).path, tools: 'none', schema: DRAFT_SCHEMA,
    prompt: `${ask}

Changed files:
${files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions})`).join('\n') || '(none)'}

The discussion:
${transcript(messages(id), 60_000)}`,
  })
  if (typeof data?.title !== 'string' || typeof data.body !== 'string') throw new HttpError(502, 'the agent returned no draft; write it yourself')
  return { title: data.title.trim().slice(0, 200), body: data.body.trim() }
}

function checkDraft(input: Partial<HandoffDraft>): HandoffDraft {
  if (typeof input.title !== 'string' || !input.title.trim()) throw new HttpError(400, 'title is required')
  return { title: input.title.trim().slice(0, 200), body: typeof input.body === 'string' ? input.body.trim() : '' }
}

export function makeTask(id: number, input: Partial<HandoffDraft>): Promise<Task> {
  return exclusive(id, async () => {
    notSpecChat(id)
    const d = checkDraft(input)
    const r = row(id)
    await pipeline.assertConfigOk(repos.byId(r.repo_id).path)
    const task = await pipeline.create({ repoId: r.repo_id, title: d.title, body: d.body, base: r.base, start: true, discussionId: id })
    changed(id)
    return task
  })
}

/** Commit, push and open the pull request; on an open one, push the newer code. The review starts at once. */
export function openPull(id: number, input: Partial<HandoffDraft>): Promise<DiscussionDetail> {
  return exclusive(id, async () => {
    notSpecChat(id)
    const r = row(id)
    const updating = r.pr_state === 'open'
    const d = updating ? { title: r.title, body: '' } : checkDraft(input)
    const repo = repos.byId(r.repo_id)
    const problem = prProblem(repo, await repos.config(repo.path))
    if (problem) throw new HttpError(400, problem)
    if (turns.has(id)) throw new HttpError(409, 'the agent is still working: wait for it, or stop it')
    await pipeline.assertConfigOk(repo.path)
    if (!(await unpushed(r))) throw new HttpError(409, 'no code was changed in this discussion yet')
    await stopChecks(id)
    await git.commitAll(r.worktree!, d.body ? `${d.title}\n\n${d.body}` : d.title)
    const sha = await git.resolveSha(r.worktree!, 'HEAD')
    await git.push(repo.path, r.branch!, env.github.token)
    const pr = (await host.findOpenPull(repo.github!, r.branch!)) ?? (await host.createPull(repo.github!, {
      title: d.title, body: `${d.body}\n\nOpened by Factory from a discussion.`.trim(), head: r.branch!, base: r.base.replace(/^origin\//, ''),
    }))
    const rv = await review.openReview({ repo: repo.path, base: r.base, head: r.branch!, pr: { number: pr.number, url: pr.url, title: pr.title, body: pr.body } })
    add(id, 'note', updating ? `Updated PR #${pr.number}` : `Opened PR #${pr.number}`)
    patch(id, { pr_number: pr.number, pr_url: pr.url, pr_state: 'open', pushed_sha: sha, review_key: rv.key })
    void runChecks(id)
    return detail(id)
  })
}

// The verify commands run in the discussion's worktree, right after everything in it was committed.
const checking = new Map<number, { abort: AbortController; done: Promise<void> }>()

function runChecks(id: number): Promise<void> {
  const abort = new AbortController()
  const save = (c: DiscussionChecks) => patch(id, { checks: JSON.stringify(c) })
  const work = async () => {
    const r = row(id)
    const checks: DiscussionChecks = { status: 'running', results: [] }
    save(checks)
    try {
      for (const command of (await repos.config(repos.byId(r.repo_id).path)).verify.commands) {
        const res = await pipeline.sh(command, r.worktree!, abort.signal)
        if (abort.signal.aborted) break
        checks.results.push(res)
        if (!res.ok) break
      }
      checks.status = abort.signal.aborted ? 'stopped' : checks.results.every((x) => x.ok) ? 'passed' : 'failed'
    } catch (e) {
      checks.status = 'failed'
      checks.results.push({ command: 'checks', ok: false, exitCode: -1, output: (e as Error).message })
    }
    // Files the checks left behind are not part of the change. Everything else is committed.
    await git.git(r.worktree!, ['reset', '-q', '--hard']).catch(() => {})
    await git.git(r.worktree!, ['clean', '-fdq']).catch(() => {})
    checking.delete(id)
    if (db.get('SELECT id FROM discussions WHERE id = ?', id)) save(checks)
  }
  const done = work()
  checking.set(id, { abort, done })
  return done
}

async function stopChecks(id: number) {
  const c = checking.get(id)
  c?.abort.abort()
  await c?.done
}

export function recheck(id: number): Promise<DiscussionDetail> {
  return exclusive(id, async () => {
    const r = row(id)
    if (r.pr_state !== 'open') throw new HttpError(409, 'open a pull request first')
    if (turns.has(id)) throw new HttpError(409, 'the agent is still working: wait for it, or stop it')
    if (await unpushed(r)) throw new HttpError(409, 'there is newer code here: update the pull request first')
    if (!checking.has(id)) void runChecks(id)
    return detail(id)
  })
}

/** Merge only what was checked and reviewed. */
export function merge(id: number): Promise<DiscussionDetail> {
  return exclusive(id, async () => {
    const r = row(id)
    const repo = repos.byId(r.repo_id)
    if (r.pr_state !== 'open' || !repo.github) throw new HttpError(409, 'there is no open pull request to merge')
    if (turns.has(id)) throw new HttpError(409, 'the agent is still working: wait for it, or stop it')
    if (await unpushed(r)) throw new HttpError(409, 'there is newer code here: update the pull request first')
    if ((JSON.parse(r.checks ?? '{}') as Partial<DiscussionChecks>).status !== 'passed') throw new HttpError(409, 'the checks have not passed')
    if ((await repos.config(repo.path)).gates.code_review !== 'off' && approval(r.review_key) !== 'approved') throw new HttpError(409, 'review the code first')
    const pr = await host.getPull(repo.github, r.pr_number!)
    if (!pr.merged) {
      if (pr.headSha !== r.pushed_sha) throw new HttpError(409, 'the pull request has commits that were not made here: merge it on GitHub')
      await host.mergePull(repo.github, r.pr_number!)
    }
    await merged(id)
    return detail(id)
  })
}

async function merged(id: number) {
  const r = row(id)
  add(id, 'note', `Merged PR #${r.pr_number}`)
  patch(id, { pr_state: 'merged' })
  await connect.refresh(repos.byId(r.repo_id), r.base)
}

/** Notice pull requests merged or closed on GitHub. */
export async function pollMerged() {
  for (const r of db.all<Row>("SELECT * FROM discussions WHERE pr_state = 'open'")) {
    const repo = repos.byId(r.repo_id)
    if (!repo.github || busy.has(r.id)) continue
    try {
      const pr = await host.getPull(repo.github, r.pr_number!)
      if (db.get<Row>('SELECT * FROM discussions WHERE id = ?', r.id)?.pr_state !== 'open') continue
      if (pr.merged) await merged(r.id)
      else if (pr.state === 'closed') {
        add(r.id, 'note', `PR #${r.pr_number} was closed on GitHub`)
        patch(r.id, { pr_state: 'closed' })
      }
    } catch (e) {
      console.warn(`[discussions] could not check PR #${r.pr_number}:`, (e as Error).message)
    }
  }
}

// Request changes on the review goes to the agent, like on a task.
review.setDiscussionDecisionHandler(async (id, _key, decision, said) => {
  if (decision === 'changes_requested') await send(id, `Changes I want on the pull request:\n${said || 'See the review.'}`)
})

// ---------------------------------------------------------------- end of life

export async function remove(id: number) {
  const r = row(id)
  await exclusive(id, async () => {
    turns.get(id)?.abort.abort()
    turns.delete(id)
    clearTimeout(timers.get(id))
    await stopChecks(id)
    endLive(id)
    live.delete(id)
    const repo = repos.byId(r.repo_id)
    if (r.worktree) await git.removeWorktree(repo.path, r.worktree)
    if (r.branch) await git.deleteBranch(repo.path, r.branch)
    db.tx(() => {
      db.run('DELETE FROM html_cards WHERE message_id IN (SELECT id FROM discussion_messages WHERE discussion_id = ?)', id)
      db.run('DELETE FROM discussion_messages WHERE discussion_id = ?', id)
      db.run('UPDATE tasks SET discussion_id = NULL WHERE discussion_id = ?', id)
      db.run('DELETE FROM discussions WHERE id = ?', id)
    })
  })
  changed(id)
}

/** After a restart: answers that were cut off wait for a click, limit pauses go on by themselves. */
export function recover() {
  for (const r of db.all<Row>('SELECT * FROM discussions')) {
    if (r.status === 'running') patch(r.id, { status: 'interrupted' })
    if (r.status === 'waiting_limit') resumeAt(r.id, r.limit_until ?? 0)
    if (r.checks && JSON.parse(r.checks).status === 'running') patch(r.id, { checks: JSON.stringify({ status: 'stopped', results: [] }) })
  }
}
