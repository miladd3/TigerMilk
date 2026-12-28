// Discussions (SPEC §6.5): talk freely to an agent about a repo, then open a pull request from the code it
// changed, or make a task for the pipeline. Each discussion has its own worktree and one agent session.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import * as claude from '../agents/claude-live.ts'
import * as codex from '../agents/codex-live.ts'
import * as connect from '../setup/connect.ts'
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import * as htmlcard from '../shared/htmlcard.ts'
import * as prompts from '../shared/prompts.ts'
import * as repos from '../repos/repos.ts'
import { modelName } from '../repos/config.ts'
import * as review from '../review/review.ts'
import * as usage from '../agents/usage.ts'
import { env } from '../shared/env.ts'
import { connected } from '../shared/github-accounts.ts'
import { alarms } from '../shared/alarms.ts'
import { lock } from '../shared/lock.ts'
import { checkPull, pushAndOpenPull } from '../shared/pull.ts'
import { runCommands } from '../shared/shell.ts'
import { shorten, slug } from '../shared/text.ts'
import { dropLeftovers, makeWorktree } from '../shared/worktree.ts'
import { create as createTask } from '../tasks/actions.ts'
import { detail as taskDetail } from '../tasks/read.ts'
import { setSpecTalk, specForChat } from '../tasks/spec.ts'
import { assertConfigOk } from '../tasks/stages.ts'
import { emit } from '../shared/events.ts'
import { host } from '../shared/github.ts'
import { HttpError } from '../repos/repos.ts'
import { schedule } from '../agents/queue.ts'
import { interactive, providers } from '../agents/index.ts'
import { choice, modelOf } from '../agents/model.ts'
import { LimitError, isSessionGone } from '../agents/types.ts'
import { splitHtml, pageTitle } from '../../shared/html.ts'
import { readQuestions, writeQuestions } from '../../shared/questions.ts'
import type {
  Decision, Discussion, DiscussionChecks, DiscussionDetail, DiscussionMessage, DiscussionStatus, TigerMilkConfig, HandoffDraft,
  Subagent, ProviderName, Repo, Task, TaskState,
} from '../../shared/types.ts'

// ---------------------------------------------------------------- rows

interface Row {
  id: number; repo_id: number; title: string; agent: ProviderName; status: DiscussionStatus; base: string
  branch: string | null; worktree: string | null; session_id: string | null; limit_until: number | null
  pr_number: number | null; pr_url: string | null; pr_state: 'open' | 'merged' | 'closed' | null
  pushed_sha: string | null; review_key: string | null; checks: string | null; created_at: string; updated_at: string
  /** The chat about this task's spec: read only, in the repo itself, without a worktree. */
  task_id: number | null
  model: string | null; effort: string | null
}
interface MessageRow { id: number; role: DiscussionMessage['role']; text: string; answered: number; at: string; work: string | null }
/** What a finished reply took. The cost is the session's so far, the rest is this reply's. */
interface Work { ms: number; tokens: number; costUsd: number; context?: number }

function row(id: number): Row {
  const r = db.get<Row>('SELECT * FROM discussions WHERE id = ?', id)
  if (!r) throw new HttpError(404, `discussion ${id} not found`)
  return r
}
const messages = (id: number) => db.all<MessageRow>('SELECT * FROM discussion_messages WHERE discussion_id = ? ORDER BY id', id)

/** The agent showed a question card after your last message (the chat's rule for an unanswered card). */
const asking = (id: number) => db.all<{ text: string }>(
  "SELECT text FROM discussion_messages WHERE discussion_id = ? AND role = 'agent' AND id > COALESCE((SELECT MAX(id) FROM discussion_messages WHERE discussion_id = ? AND role = 'you'), 0)", id, id,
).some((m) => readQuestions(m.text))

const toDiscussion = (r: Row): Discussion => ({
  id: r.id, repoId: r.repo_id, title: r.title, agent: r.agent, model: r.model ?? undefined, effort: r.effort ?? undefined, status: r.status, base: r.base, branch: r.branch ?? undefined,
  limitUntil: r.limit_until ?? undefined,
  asking: asking(r.id),
  pr: r.pr_number ? { number: r.pr_number, url: r.pr_url ?? '', state: r.pr_state ?? 'open' } : undefined,
  createdAt: r.created_at, updatedAt: r.updated_at,
})

const changed = (id: number) => emit({ type: 'discussion', discussionId: id })

function patch(id: number, p: Partial<Omit<Row, 'id'>>) {
  db.update('discussions', id, { ...p, updated_at: db.now() })
  changed(id)
}

function add(id: number, role: MessageRow['role'], text: string, answered = role !== 'you'): number {
  const msg = db.run('INSERT INTO discussion_messages (discussion_id, role, text, answered, at) VALUES (?, ?, ?, ?, ?)', id, role, text, answered ? 1 : 0, db.now())
  if (role === 'agent') htmlcard.store(msg, text)
  changed(id)
  return msg
}

/** A note the agent must know about too: it goes along with the next message, once. */
const addNews = (id: number, text: string) => add(id, 'note', text, false)

/** One human action per discussion at a time. */
const busy = lock('another action on this discussion is still running')
const exclusive = busy.run

// ---------------------------------------------------------------- read

export function list(): Discussion[] {
  return db.all<Row>('SELECT * FROM discussions WHERE task_id IS NULL ORDER BY updated_at DESC').map(toDiscussion)
}

function prProblem(repo: Repo, cfg: TigerMilkConfig): string | undefined {
  if (cfg.git.host !== 'github') return 'tigermilk.yaml says git.host is none, so there is nowhere to open a pull request.'
  if (!repo.github) return 'This repository is not on GitHub.'
  if (!connected()) return 'Connect GitHub first (Settings).'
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
  const said = messages(id).map((m) => ({ ...m, work: m.work ? (JSON.parse(m.work) as Work) : undefined }))
  const works = said.flatMap((m) => m.work ?? [])
  return {
    ...toDiscussion(r), repo,
    used: works.length ? { ...works.at(-1)!, tokens: works.reduce((n, w) => n + w.tokens, 0) } : undefined,
    messages: said.map((m) => ({
      id: m.id, work: m.work, at: m.at, role: m.role,
      parts: m.role === 'agent' ? htmlcard.parts(m.id, m.text) : m.role === 'subagent' ? [] : [{ kind: 'text', text: m.text }],
      subagent: m.role === 'subagent' ? JSON.parse(m.text) as Subagent : undefined,
    })),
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

type Note = 'discussion-continue'

/** The talk so far, for an agent that has no memory of it. Pages are named, not repeated. */
function transcript(list: MessageRow[], max = 30_000): string {
  const text = list.filter((m) => m.role === 'you' || m.role === 'agent').map((m) => {
    const said = splitHtml(m.text).map((p) => (p.kind === 'text' ? p.text : p.kind === 'html' ? `[showed a page: ${pageTitle(p.html)}]` : '')).join('\n')
    return `${m.role === 'you' ? 'Owner' : 'Agent'}: ${said}`
  }).join('\n\n')
  return text.length > max ? `…${text.slice(-max)}` : text
}

const newsText = (list: MessageRow[]) => {
  const news = list.filter((m) => m.role === 'note' && !m.answered)
  return news.length ? `What happened since your last reply:\n${news.map((m) => `- ${m.text}`).join('\n')}` : ''
}

/** `waiting`: there is a message to answer. News alone waits for the next one. */
function promptFor(id: number, hasSession: boolean, note?: Note): { prompt: string; upTo: number; waiting: boolean } {
  const all = messages(id)
  const { pr } = toDiscussion(row(id))
  const open = all.filter((m) => m.role === 'you' && !m.answered)
  const before = all.filter((m) => m.answered)
  // A spec chat gets the spec at the start, and again when it changed since the last question.
  const taskId = row(id).task_id
  const own = prompts.read(repos.byId(row(id).repo_id).path).set
  const spec = taskId ? specForChat(taskId) : undefined
  const lastAsked = before.filter((m) => m.role === 'you').at(-1)?.at ?? ''
  return {
    upTo: all.filter((m) => !m.answered).at(-1)?.id ?? 0,
    waiting: open.length > 0,
    prompt: [
      spec && (!hasSession || spec.at > lastAsked) ? `The spec as it is now:\n${spec.text}` : '',
      !hasSession && transcript(before) ? `The discussion so far:\n${transcript(before)}\n\nWhat they say now:` : '',
      // A new session was never told about the pull request.
      newsText(all) || (!hasSession && pr ? `Pull request #${pr.number} of this discussion is ${pr.state}.` : ''),
      note ? prompts.text(own, note) : '',
      open.map((m) => m.text).join('\n\n'),
    ].filter(Boolean).join('\n\n') || prompts.text(own, 'discussion-continue'),
  }
}

/** What was picked in the chat, else what tigermilk.yaml says. */
function choiceFor(r: Row, cfg: TigerMilkConfig): ReturnType<typeof choice> {
  const set = choice(cfg, r.task_id ? 'spec' : 'discussion', r.agent)
  return { modelName: r.model ?? set.modelName, effort: r.effort ?? set.effort }
}

interface Turn {
  abort: AbortController
  started?: boolean
  /** The last message the agent has got. */
  upTo: number
}
const turns = new Map<number, Turn>()
/** The agent stays open during the talk. */
const talks = { claude, codex }

async function ensureWorktree(id: number): Promise<string> {
  const r = row(id)
  if (r.worktree && existsSync(r.worktree)) return r.worktree
  const repo = repos.byId(r.repo_id)
  if (r.task_id) return repo.path
  await connect.refresh(repo, r.base)
  const branch = r.branch ?? `${(await repos.config(repo.path)).git.branch_prefix}d${id}${slug(r.title)}`
  const dir = await makeWorktree(repo.path, `discussion-${id}`, branch, r.base)
  patch(id, { branch, worktree: dir })
  return dir
}

/** Subagents that were at work when a reply, or TigerMilk, ended. */
const stopSubagents = (id: number) =>
  db.run("UPDATE discussion_messages SET text = json_set(text, '$.state', 'stopped') WHERE discussion_id = ? AND role = 'subagent' AND json_extract(text, '$.state') = 'running'", id)

/** Let the agent answer every open message. Never throws: problems end up in the discussion. */
async function answer(id: number, note?: Note): Promise<void> {
  const me: Turn = { abort: new AbortController(), upTo: 0 }
  turns.set(id, me)
  const mine = () => turns.get(id) === me
  const subagents = new Map<string, { msg: number; subagent: Subagent }>()
  let again: Note | true | undefined
  patch(id, { status: 'running', limit_until: null })
  try {
    await stopChecks(id)
    // It may have been merged on GitHub a moment ago. A slow GitHub doesn't hold up the answer.
    await Promise.race([checkPr(row(id)), sleep(3000, undefined, { ref: false })])
    const cwd = await ensureWorktree(id)
    await schedule({
      priority: 'discussion', provider: row(id).agent,
      start: async () => {
        if (!mine()) return
        me.started = true
        const r = row(id)
        const p = promptFor(id, !!r.session_id, note)
        const repoPath = repos.byId(r.repo_id).path
        const cfg = await repos.config(repoPath)
        const own = prompts.read(repoPath, cfg).set
        const tools = r.task_id ? 'read' : 'discuss'
        me.upTo = p.upTo
        const began = Date.now()
        const { tokens, costUsd, context } = await talks[r.agent].run(id, {
          cwd, persist: true, tools, toolNames: cfg.tools[tools], system: prompts.withInstructions(own, prompts.text(own, r.task_id ? 'spec-chat' : 'discussion')),
          subagents: r.task_id || !cfg.discussions.subagents ? undefined : {
            description: prompts.text(own, 'subagent-when'), prompt: prompts.withInstructions(own, prompts.text(own, 'subagent')),
            tools: cfg.tools.subagent, max: cfg.discussions.subagents,
          },
          ...choiceFor(r, cfg), prompt: p.prompt, resume: r.session_id ?? undefined, signal: me.abort.signal,
          onSession: (s) => { if (mine()) db.run('UPDATE discussions SET session_id = ? WHERE id = ?', s, id) },
          // A question about a spec is asked in words: that chat only answers.
          onAsk: r.task_id ? undefined : (q) => { if (mine()) add(id, 'agent', writeQuestions(q)) },
          onSubagent: r.task_id ? undefined : (key, { step, ...news }) => {
            if (!mine()) return
            const known = subagents.get(key)
            const subagent: Subagent = { title: 'Subagent', state: 'running', steps: [], ...known?.subagent, ...news }
            if (step) subagent.steps = [...subagent.steps, step.replaceAll(`${cwd}/`, '')]
            const text = JSON.stringify(subagent)
            subagents.set(key, { subagent, msg: known?.msg ?? add(id, 'subagent', text) })
            if (!known) return
            db.run('UPDATE discussion_messages SET text = ? WHERE id = ?', text, known.msg)
            changed(id)
          },
          onDelta: (t) => { if (mine()) onDelta(id, t) },
          onLog: (kind, text) => {
            if (!mine()) return
            if (kind === 'text') endLive(id)
            add(id, kind === 'text' ? 'agent' : kind === 'tool' ? 'tool' : 'note', text.replaceAll(`${cwd}/`, ''))
          },
        })
        const work: Work = { ms: Date.now() - began, tokens, costUsd, context }
        if (mine()) db.run("UPDATE discussion_messages SET work = ? WHERE id = (SELECT MAX(id) FROM discussion_messages WHERE discussion_id = ? AND role = 'agent' AND id > ?)", JSON.stringify(work), id, p.upTo)
      },
    })
    if (!mine()) return
    usage.succeeded(row(id).agent)
    db.run('UPDATE discussion_messages SET answered = 1 WHERE discussion_id = ? AND id <= ?', id, me.upTo)
    // A message that came in just as the agent finished gets its own answer.
    if (promptFor(id, true).waiting) again = true
    else patch(id, { status: 'idle' })
  } catch (e) {
    if (!mine()) return
    saveCutOff(id)
    const r = row(id)
    if (e instanceof LimitError) {
      const until = me.started ? usage.pause(r.agent, e.resetAt) : (e.resetAt ?? Date.now() + env.limitBackoffMs)
      patch(id, { status: 'waiting_limit', limit_until: until })
      resumeAt(id, until)
    } else if (r.session_id && isSessionGone(e as Error)) {
      // The new session gets the talk so far.
      db.run('UPDATE discussions SET session_id = NULL WHERE id = ?', id)
      again = true
    } else {
      add(id, 'error', (e as Error).message)
      patch(id, { status: 'interrupted' })
    }
  } finally {
    if (mine()) {
      stopSubagents(id)
      endLive(id)
      turns.delete(id)
    }
  }
  if (again) return answer(id, again === true ? undefined : again)
}

const limitResets = alarms()
function resumeAt(id: number, at: number) {
  limitResets.set(id, at, () => {
    if (db.get<Row>('SELECT * FROM discussions WHERE id = ?', id)?.status === 'waiting_limit') void answer(id, 'discussion-continue')
  })
}

function checkText(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'type a message')
  return text.trim().slice(0, 50_000)
}

const IMAGE_DIR = '.tigermilk-images'

/** Put pasted images (data URLs) in the worktree, where the agent can open them. Returns the text that names them. */
async function saveImages(id: number, images: unknown): Promise<string> {
  if (images === undefined) return ''
  if (!Array.isArray(images) || images.length > 5) throw new HttpError(400, 'attach up to 5 images')
  const files = images.map((url) => {
    const m = /^data:image\/(png|jpeg|gif|webp);base64,/.exec(url)
    if (!m) throw new HttpError(400, 'images must be PNG, JPEG, GIF or WebP')
    if (url.length > 14_000_000) throw new HttpError(413, 'an image can be up to 10 MB')
    return { name: `${randomBytes(4).toString('hex')}.${m[1]}`, data: Buffer.from(url.slice(m[0].length), 'base64') }
  })
  if (!files.length) return ''
  notSpecChat(id)
  const { worktree } = row(id)
  if (turns.has(id) && !(worktree && existsSync(worktree))) throw new HttpError(409, 'the discussion is still starting: send the image in a moment')
  const dir = join(await ensureWorktree(id), IMAGE_DIR)
  mkdirSync(dir, { recursive: true })
  // The folder ignores itself, so images never count as changed code or end up in the pull request.
  writeFileSync(join(dir, '.gitignore'), '*\n')
  for (const f of files) writeFileSync(join(dir, f.name), f.data)
  return `\n\nAttached images: ${files.map((f) => `${IMAGE_DIR}/${f.name}`).join(', ')}`
}

/** The CLI decides whether it knows the name; here it only has to be one, not a flag. */
function checkModel(input: { model?: unknown; effort?: unknown }): Pick<Row, 'model' | 'effort'> {
  const problems: string[] = []
  const pick = (v: unknown, name: string) => modelName(v || undefined, name, problems) ?? null
  const picked = { model: pick(input.model, 'model'), effort: pick(input.effort, 'effort') }
  if (problems.length) throw new HttpError(400, problems.join('; '))
  return picked
}

/** Claude switches at once, also while it answers; Codex from the next message on. */
export async function setModel(id: number, input: { model?: unknown; effort?: unknown }): Promise<Discussion> {
  patch(id, checkModel(input))
  const cfg = await repos.config(repos.byId(row(id).repo_id).path)
  const r = row(id)
  const { modelName, effort } = choiceFor(r, cfg)
  if (r.agent === 'claude') claude.setModel(id, modelOf('claude', { modelName }), effort)
  return toDiscussion(r)
}

export async function create(input: { repoId: number; text: string; agent?: ProviderName; model?: string; effort?: string; images?: string[] }): Promise<Discussion> {
  const text = checkText(input.text)
  const repo = repos.byId(Number(input.repoId))
  const agent = input.agent ?? (await repos.config(repo.path)).agents.discussion
  if (!(agent in providers)) throw new HttpError(400, 'agent must be claude or codex')
  const { model, effort } = checkModel(input)
  const title = shorten(text.split('\n')[0], 80)
  const id = db.run('INSERT INTO discussions (repo_id, title, agent, model, effort, status, base, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    repo.id, title, agent, model, effort, 'idle', repo.defaultBranch, db.now(), db.now())
  try {
    add(id, 'you', text + await saveImages(id, input.images))
  } catch (e) {
    await remove(id)
    throw e
  }
  void answer(id)
  return toDiscussion(row(id))
}

/** Ask something about a task's spec. The first question starts its chat. */
export async function askSpec(taskId: number, input: unknown): Promise<Discussion> {
  const text = checkText(input)
  specForChat(taskId)
  const chat = specChat(taskId)
  if (chat) return send(chat, text)
  const t = await taskDetail(taskId)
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

setSpecTalk((taskId, since) => {
  const id = specChat(taskId)
  return id ? transcript(messages(id).filter((m) => m.at > since), 12_000) : ''
})

/** A spec chat changes no code, so there is nothing to hand off. */
function notSpecChat(id: number) {
  if (row(id).task_id) throw new HttpError(409, 'this is the chat about a spec: approve the spec instead')
}

/** Say something. While the agent answers, it reads this between two steps. */
export async function send(id: number, input: unknown, images?: unknown): Promise<Discussion> {
  const text = checkText(input) + await saveImages(id, images)
  if (busy.has(id)) throw new HttpError(409, 'wait until the pull request is ready')
  const r = row(id)
  const msg = add(id, 'you', text)
  const turn = turns.get(id)
  if (turn?.started) {
    // When the reply just ended, answer() finds the message and starts the next one.
    const news = newsText(messages(id).filter((m) => m.id > turn.upTo))
    if (talks[r.agent].steer(id, news ? `${news}\n\n${text}` : text)) turn.upTo = msg
  } else if (!turn && r.status !== 'waiting_limit') void answer(id)
  return toDiscussion(row(id))
}

export function stop(id: number): Discussion {
  const turn = turns.get(id)
  const r = row(id)
  if (!turn && r.status !== 'waiting_limit') return toDiscussion(r)
  turns.delete(id)
  limitResets.clear(id)
  turn?.abort.abort()
  saveCutOff(id)
  stopSubagents(id)
  // News it was not told yet is kept for the next message.
  db.run("UPDATE discussion_messages SET answered = 1 WHERE discussion_id = ? AND (role = 'you' OR id <= ?)", id, turn?.upTo ?? 0)
  add(id, 'note', 'You stopped the agent')
  patch(id, { status: 'idle', limit_until: null })
  return toDiscussion(row(id))
}

/** Go on after an error or a restart. */
export function resume(id: number): Discussion {
  if (row(id).status !== 'interrupted' || turns.has(id)) throw new HttpError(409, 'there is nothing to continue')
  void answer(id, 'discussion-continue')
  return toDiscussion(row(id))
}

// ---------------------------------------------------------------- hand-off: pull request or task

const DRAFT_SCHEMA = { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } }

export async function draft(id: number, kind: unknown): Promise<HandoffDraft> {
  if (kind !== 'pr' && kind !== 'task') throw new HttpError(400, 'kind must be pr or task')
  notSpecChat(id)
  const r = row(id)
  const files = r.worktree && existsSync(r.worktree) ? await git.worktreeChanges(r.worktree, r.base) : []
  const repoPath = repos.byId(r.repo_id).path
  const { data } = await interactive<HandoffDraft>(r.agent, {
    cwd: repoPath, tools: 'none', schema: DRAFT_SCHEMA, ...choice(await repos.config(repoPath), 'discussion', r.agent),
    prompt: prompts.text(prompts.read(repoPath).set, kind === 'pr' ? 'discussion-pr' : 'discussion-task', {
      base: r.base, discussion: transcript(messages(id), 60_000),
      files: files.map((f) => `- ${f.path} (${f.status}, +${f.additions} -${f.deletions})`).join('\n') || '(none)',
    }),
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
    await assertConfigOk(repos.byId(r.repo_id).path)
    const task = await createTask({ repoId: r.repo_id, title: d.title, body: d.body, base: r.base, start: true, discussionId: id })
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
    await assertConfigOk(repo.path)
    if (!(await unpushed(r))) throw new HttpError(409, 'no code was changed in this discussion yet')
    await stopChecks(id)
    await git.commitAll(r.worktree!, d.body ? `${d.title}\n\n${d.body}` : d.title)
    const sha = await git.resolveSha(r.worktree!, 'HEAD')
    const pr = await pushAndOpenPull(repo, { branch: r.branch!, base: r.base, title: d.title, 
      body: prompts.text(prompts.read(repo.path).set, 'pull-request-discussion', { about: d.body, title: d.title }) })
    const rv = await review.openReview({ repo: repo.path, base: r.base, head: r.branch!, pr: { number: pr.number, url: pr.url, title: pr.title, body: pr.body } })
    addNews(id, updating ? `Updated PR #${pr.number}` : `Opened PR #${pr.number}`)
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
      const { verify } = await repos.config(repos.byId(r.repo_id).path)
      checks.results = await runCommands(verify.commands, r.worktree!, abort.signal, verify.timeout)
      checks.status = abort.signal.aborted ? 'stopped' : checks.results.every((x) => x.ok) ? 'passed' : 'failed'
    } catch (e) {
      checks.status = 'failed'
      checks.results.push({ command: 'checks', ok: false, exitCode: -1, output: (e as Error).message })
    }
    // Files the checks left behind are not part of the change. Everything else is committed.
    await dropLeftovers(r.worktree!).catch(() => {})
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
    const cfg = await repos.config(repo.path)
    if (cfg.gates.code_review !== 'off' && approval(r.review_key) !== 'approved') throw new HttpError(409, 'review the code first')
    const pr = await host.getPull(repo.github, r.pr_number!)
    if (!pr.merged) {
      if (pr.headSha !== r.pushed_sha) throw new HttpError(409, 'the pull request has commits that were not made here: merge it on GitHub')
      await host.mergePull(repo.github, r.pr_number!, cfg.git.merge_method)
    }
    await merged(id)
    return detail(id)
  })
}

async function merged(id: number) {
  const r = row(id)
  addNews(id, `Merged PR #${r.pr_number}`)
  patch(id, { pr_state: 'merged' })
  await connect.refresh(repos.byId(r.repo_id), r.base)
}

/** Notice pull requests merged or closed on GitHub. */
export async function pollMerged() {
  for (const r of db.all<Row>("SELECT * FROM discussions WHERE pr_state = 'open'")) await checkPr(r)
}

async function checkPr(r: Row) {
  if (r.pr_state !== 'open' || busy.has(r.id)) return
  // It may have been merged here, or deleted, while GitHub answered.
  const stillOpen = () => db.get<Row>('SELECT * FROM discussions WHERE id = ?', r.id)?.pr_state === 'open'
  await checkPull(r.repo_id, r.pr_number!, {
    merged: () => stillOpen() && merged(r.id),
    closed: () => {
      if (!stillOpen()) return
      addNews(r.id, `PR #${r.pr_number} was closed on GitHub`)
      patch(r.id, { pr_state: 'closed' })
    },
  })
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
    talks[r.agent].close(id)
    limitResets.clear(id)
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
    stopSubagents(r.id)
    if (r.status === 'running') patch(r.id, { status: 'interrupted' })
    if (r.status === 'waiting_limit') resumeAt(r.id, r.limit_until ?? 0)
    if (r.checks && JSON.parse(r.checks).status === 'running') patch(r.id, { checks: JSON.stringify({ status: 'stopped', results: [] }) })
  }
}
