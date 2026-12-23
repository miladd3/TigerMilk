// HTTP API, Server-Sent Events and the built UI. node:http only.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import * as auth from './setup/auth.ts'
import * as connect from './setup/connect.ts'
import * as review from './review/review.ts'
import * as repos from './repos/repos.ts'
import * as tasks from './tasks/read.ts'
import * as actions from './tasks/actions.ts'
import * as messages from './tasks/messages.ts'
import * as merging from './tasks/merge.ts'
import * as discussions from './discussions/discussions.ts'
import * as htmlcard from './shared/htmlcard.ts'
import * as preview from './tasks/preview.ts'
import * as update from './update/update.ts'
import * as usage from './agents/usage.ts'
import * as queue from './agents/queue.ts'
import { models, providers } from './agents/index.ts'
import { subscribe } from './shared/events.ts'
import { env } from './shared/env.ts'
import { HttpError } from './repos/repos.ts'
import { LimitError } from './agents/types.ts'
import type { ProviderName, UsageReport } from '../shared/types.ts'

const DIST = resolve(import.meta.dirname, '../web/dist')

type Handler = (p: Record<string, string>, q: URLSearchParams, body: any) => unknown
const routes: [string, RegExp, Handler][] = []
function route(method: string, path: string, h: Handler) {
  routes.push([method, new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), h])
}
const int = (s: string | null | undefined) => {
  const n = Number(s)
  if (!Number.isInteger(n)) throw new HttpError(400, `expected a number, got ${s}`)
  return n
}

async function usageReport(): Promise<UsageReport> {
  const list: ProviderName[] = ['claude', 'codex']
  const repo = repos.list()[0]
  const cfg = repo ? await repos.config(repo.path) : undefined
  return {
    providers: await Promise.all(list.map(async (p) => {
      const u = usage.utilization(p)
      return {
        provider: p, available: await providers[p].available(), utilization: u?.value, utilizationSource: u?.source,
        resetsAt: usage.resetsAt(p), pausedUntil: usage.pausedUntil(p), ...queue.stats(p),
      }
    })),
    reserveForReview: cfg?.limits.reserve_for_review ?? 85,
  }
}

// M1 review
route('GET', '/api/reviews', () => review.recent())
route('GET', '/api/branches', (_, q) => review.branches(q.get('repo') ?? ''))
route('POST', '/api/reviews', (_, __, b) => review.openReview({ repo: b.repo, base: b.base, head: b.head }))
route('POST', '/api/reviews/pull', (_, __, b) => review.openPull({ repo: b.repo, number: b.number }))
route('GET', '/api/reviews/:key', (p) => review.getReview(p.key))
route('GET', '/api/reviews/:key/file', (p, q) => review.fileView(p.key, q.get('path') ?? ''))
route('POST', '/api/reviews/:key/why', (p, _, b) => review.why(p.key, b.path))
route('POST', '/api/reviews/:key/notes', (p, _, b) => review.explain(p.key, b.path))
route('PATCH', '/api/reviews/:key/files', (p, _, b) => review.setFile(p.key, b))
route('POST', '/api/reviews/:key/decision', (p, _, b) => review.decide(p.key, b.decision, b.comment))
route('POST', '/api/reviews/:key/retry', (p) => review.retryAi(p.key))
route('GET', '/api/reviews/:key/threads', (p) => review.listThreads(p.key))
route('POST', '/api/reviews/:key/ask', (p, _, b) => review.ask(p.key, b))
route('GET', '/api/reviews/:key/comments', (p) => review.listComments(p.key))
route('POST', '/api/reviews/:key/comments', (p, _, b) => review.addComment(p.key, b))
route('DELETE', '/api/reviews/:key/comments/:id', (p) => (review.deleteComment(p.key, int(p.id)), { ok: true }))

// repos and tigermilk.yaml
route('GET', '/api/repos', () => repos.list())
route('POST', '/api/repos', (_, __, b) => repos.add(b))
route('PATCH', '/api/repos/:id', (p, _, b) => repos.update(int(p.id), b))
route('GET', '/api/repos/:id/config', (p) => repos.readConfig(repos.byId(int(p.id)).path))
route('PUT', '/api/repos/:id/config', (p, _, b) => repos.saveConfig(int(p.id), b))
route('GET', '/api/repos/:id/branches', async (p) => review.branches(repos.byId(int(p.id)).path))

// tasks
route('GET', '/api/tasks', (_, q) => tasks.list(q.get('repo') ? int(q.get('repo')) : undefined))
route('POST', '/api/tasks', (_, __, b) => actions.create(b))
route('GET', '/api/tasks/:id', (p) => tasks.detail(int(p.id)))
route('DELETE', '/api/tasks/:id', async (p) => {
  await discussions.removeSpecChat(int(p.id))
  await actions.remove(int(p.id))
  return { ok: true }
})
route('POST', '/api/tasks/:id/start', (p) => actions.start(int(p.id)))
route('POST', '/api/tasks/:id/spec', (p, _, b) => actions.specDecision(int(p.id), b.decision, b.comment, b.spec))
route('POST', '/api/tasks/:id/spec/draft', (p, _, b) => actions.pickDraft(int(p.id), int(b.n)))
route('POST', '/api/tasks/:id/spec/ask', (p, _, b) => discussions.askSpec(int(p.id), b.text))
route('POST', '/api/tasks/:id/messages', (p, _, b) => messages.message(int(p.id), b.text, b.spec))
route('POST', '/api/tasks/:id/unlock', (p, _, b) => messages.unlock(int(p.id), b.path))
route('POST', '/api/tasks/:id/follow-up', (p, _, b) => actions.followUp(int(p.id), b))
route('GET', '/api/tasks/:id/notes', (p, q) => tasks.notes(int(p.id), Number(q.get('after') ?? 0)))
route('GET', '/api/tasks/:id/changes', (p) => tasks.changes(int(p.id)))
route('GET', '/api/tasks/:id/preview', async (p) => preview.list((await tasks.detail(int(p.id))).id))
route('POST', '/api/tasks/:id/preview', async (p, _, b) => {
  const t = await tasks.detail(int(p.id))
  if (t.state === 'done') throw new HttpError(409, 'this task is merged: its worktree is gone')
  await preview.start(t, b.target ?? 'task')
  return preview.list(t.id)
})
route('DELETE', '/api/tasks/:id/preview', async (p, q) => {
  const target = q.get('target')
  if (target === 'task' || target === 'base') await preview.stop(int(p.id), target)
  else await preview.stopTask(int(p.id))
  return preview.list(int(p.id))
})
route('POST', '/api/tasks/:id/answer', (p, _, b) => actions.answer(int(p.id), b.answer))
route('POST', '/api/tasks/:id/pass-step', (p) => actions.passStep(int(p.id)))
route('POST', '/api/tasks/:id/retry', (p) => actions.retry(int(p.id)))
route('POST', '/api/tasks/:id/merge', (p, _, b) => merging.merge(int(p.id), b))
route('GET', '/api/runs/:id/prompts', (p) => tasks.sentPrompts(int(p.id)))
route('GET', '/api/runs/:id/events', (p, q) => tasks.runEvents(int(p.id), Number(q.get('after') ?? 0)))

// discussions
route('GET', '/api/repos/:id/models', async (p) => models(await repos.config(repos.byId(int(p.id)).path)))
route('GET', '/api/discussions', () => discussions.list())
route('POST', '/api/discussions', (_, __, b) => discussions.create(b))
route('GET', '/api/discussions/:id', (p) => discussions.detail(int(p.id)))
route('PATCH', '/api/discussions/:id', (p, _, b) => discussions.setModel(int(p.id), b))
route('DELETE', '/api/discussions/:id', async (p) => (await discussions.remove(int(p.id)), { ok: true }))
route('POST', '/api/discussions/:id/messages', (p, _, b) => discussions.send(int(p.id), b.text, b.images))
route('POST', '/api/discussions/:id/stop', (p) => discussions.stop(int(p.id)))
route('POST', '/api/discussions/:id/continue', (p) => discussions.resume(int(p.id)))
route('POST', '/api/discussions/:id/draft', (p, _, b) => discussions.draft(int(p.id), b.kind))
route('POST', '/api/discussions/:id/pr', (p, _, b) => discussions.openPull(int(p.id), b))
route('POST', '/api/discussions/:id/checks', (p) => discussions.recheck(int(p.id)))
route('POST', '/api/discussions/:id/merge', (p) => discussions.merge(int(p.id)))
route('POST', '/api/discussions/:id/task', (p, _, b) => discussions.makeTask(int(p.id), b))

// connecting a fresh server (welcome page)
route('GET', '/api/connect', () => connect.status())
route('POST', '/api/connect/claude', () => connect.claudeStart())
route('POST', '/api/connect/claude/code', (_, __, b) => connect.claudeFinish(b.code))
route('POST', '/api/connect/github', (_, __, b) => connect.saveGithub(b.token))
route('GET', '/api/connect/github/repos', () => connect.githubRepos())
route('POST', '/api/repos/clone', (_, __, b) => connect.clone(b.slug))

route('GET', '/api/usage', () => usageReport())

// a new version of TigerMilk itself
route('GET', '/api/update', () => update.state())
route('POST', '/api/update', () => update.start())

async function readBody(req: IncomingMessage): Promise<any> {
  let s = ''
  for await (const c of req) s += c
  if (!s) return {}
  try {
    return JSON.parse(s)
  } catch {
    throw new HttpError(400, 'body must be JSON')
  }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(data ?? null))
}

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
}

async function serveStatic(path: string, res: ServerResponse) {
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return send(res, 400, { error: 'bad path' })
  }
  let file = join(DIST, decoded)
  const isFile = (f: string) => existsSync(f) && statSync(f).isFile()
  if (!file.startsWith(DIST + sep) || !isFile(file)) file = join(DIST, 'index.html')
  if (!existsSync(file)) {
    res.writeHead(404).end('UI not built. Run `npm run build`, or use `npm run dev`.')
    return
  }
  const immutable = file.includes('/assets/')
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' })
  res.end(await readFile(file))
}

function events(req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  res.write(': connected\n\n')
  const off = subscribe((e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
  req.on('close', () => {
    off()
    clearInterval(ping)
  })
}

const HOST_OK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\]|[\w-]+(\.[\w-]+)*\.ts\.net)$/i

/**
 * Cross-site protection. Writes must be JSON (a cross-site form or text/plain POST can't send that without a
 * CORS preflight, which we never answer), and a browser Origin must match the Host. Without a password, only
 * host names that DNS rebinding can't spoof are accepted: IP addresses, localhost, Tailscale names and
 * TIGERMILK_ALLOWED_HOSTS. "Origin: null" is a sandboxed page, such as an HTML card an agent wrote: never let it in.
 */
function crossSiteProblem(req: IncomingMessage): string | null {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '')
  if (!auth.required() && !HOST_OK.test(host) && !env.allowedHosts.includes(host.toLowerCase())) return `host ${host} not allowed (set TIGERMILK_PASSWORD or TIGERMILK_ALLOWED_HOSTS)`
  const origin = req.headers.origin
  if (origin === 'null') return 'cross-site request refused'
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return 'cross-site request refused'
    } catch {
      return 'bad origin'
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
    const type = req.headers['content-type'] ?? ''
    const length = Number(req.headers['content-length'] ?? 0)
    if ((length > 0 || req.headers['transfer-encoding']) && !type.startsWith('application/json')) return 'send JSON'
  }
  return null
}

export function createApp(): Server {
  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(`[http] ${req.method} ${req.url}:`, (e as Error).message)
      if (!res.headersSent) send(res, 500, { error: 'internal error' })
      else res.end()
    })
  })
}

/** The only API open to people who are not signed in. */
async function authRoute(req: IncomingMessage, res: ServerResponse, path: string) {
  try {
    if (req.method === 'GET' && path === '/api/auth') return send(res, 200, auth.state(req))
    if (req.method === 'POST' && path === '/api/auth/logout') return send(res, 200, auth.logout(req))
    if (Number(req.headers['content-length'] ?? Infinity) > 4096) throw new HttpError(413, 'too large')
    if (req.method === 'POST' && path === '/api/auth/setup') return send(res, 200, auth.setup(await readBody(req)))
    if (req.method === 'POST' && path === '/api/auth/login') return send(res, 200, auth.login(await readBody(req)))
    send(res, 404, { error: 'not found' })
  } catch (e) {
    if (!(e instanceof HttpError)) throw e
    send(res, e.status, { error: e.message })
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const problem = crossSiteProblem(req)
  if (problem) return send(res, 403, { error: problem })
  const url = new URL(req.url ?? '/', 'http://x')
  const card = url.pathname.match(htmlcard.PATH)
  if (card) return htmlcard.serve(card[1], res)
  // The UI's own files hold no data, and the login page needs them.
  if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res)
  if (url.pathname === '/api/auth' || url.pathname.startsWith('/api/auth/')) return authRoute(req, res, url.pathname)
  // No www-authenticate header: the UI has a login page, the browser's popup must not cover it.
  if (!auth.authorized(req)) return send(res, 401, { error: 'Sign in first.' })
  if (url.pathname === '/api/events') return events(req, res)
  for (const [method, re, h] of routes) {
    const m = req.method === method && url.pathname.match(re)
    if (!m) continue
    try {
      return send(res, 200, await h(m.groups ?? {}, url.searchParams, await readBody(req)))
    } catch (e) {
      const err = e as Error & { status?: number }
      const status = err instanceof LimitError ? 429 : err instanceof HttpError || typeof err.status === 'number' ? err.status ?? 500 : 500
      if (status >= 500) console.error(`[api] ${req.method} ${url.pathname}:`, err.message)
      return send(res, status, { error: err.message })
    }
  }
  send(res, 404, { error: 'not found' })
}
