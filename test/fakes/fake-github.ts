// Fake GitHub REST API for tests: the endpoints server/shared/github.ts uses, backed by local bare repos.
// PRs get real refs/pull/N/head refs and merges are real git merges in the bare repo.
// Run standalone for Playwright: node test/fakes/fake-github.ts <port> <token> owner/name=/path/to/bare.git …
import { createServer, type Server } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface FakePull {
  number: number
  title: string
  body: string
  head: string
  base: string
  state: 'open' | 'closed'
  merged: boolean
}

const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

/** `token` is the login "me" and reaches every repository. `others`: more accounts by token, each with the repositories it can change and those it can only see. */
export interface FakeAccount { login: string; write: string[]; read?: string[] }
export function startFakeGitHub(opts: { repos: Record<string, string>; token: string; others?: Record<string, FakeAccount>; port?: number }) {
  const pulls = new Map<string, FakePull[]>()
  const requests: { method: string; path: string; auth?: string }[] = []

  /** Like GitHub: a push to the branch moves the open pull request's head. */
  function followBranch(p: FakePull, slug: string) {
    if (p.state !== 'open') return
    try {
      g(opts.repos[slug], 'update-ref', `refs/pull/${p.number}/head`, g(opts.repos[slug], 'rev-parse', '--verify', '-q', `refs/heads/${p.head}`))
    } catch { /* branch deleted: the head stays */ }
  }
  const json = (p: FakePull, slug: string) => (followBranch(p, slug), {
    number: p.number, title: p.title, body: p.body, state: p.state, merged: p.merged, merged_at: p.merged ? new Date().toISOString() : null,
    html_url: `https://github.example/${slug}/pull/${p.number}`,
    base: { ref: p.base }, head: { ref: p.head, sha: g(opts.repos[slug], 'rev-parse', `refs/pull/${p.number}/head`) },
  })

  function addPull(slug: string, input: { title: string; body?: string; head: string; base: string }): FakePull {
    const bare = opts.repos[slug]
    const sha = g(bare, 'rev-parse', `refs/heads/${input.head}`)
    const list = pulls.get(slug) ?? []
    const p: FakePull = { number: list.length + 1, title: input.title, body: input.body ?? '', head: input.head, base: input.base, state: 'open', merged: false }
    g(bare, 'update-ref', `refs/pull/${p.number}/head`, sha)
    list.push(p)
    pulls.set(slug, list)
    return p
  }

  function merge(slug: string, p: FakePull, method: string) {
    const bare = opts.repos[slug]
    const tmp = mkdtempSync(join(tmpdir(), 'fakegh-'))
    try {
      execFileSync('git', ['clone', '-q', '-b', p.base, bare, tmp])
      const as = ['-c', 'user.name=GitHub', '-c', 'user.email=gh@example.com']
      if (method === 'squash') {
        g(tmp, 'merge', '--squash', '-q', `origin/${p.head}`)
        g(tmp, ...as, 'commit', '-q', '-m', `${p.title} (#${p.number})`)
      } else g(tmp, ...as, 'merge', '--no-ff', '-q', '-m', `Merge pull request #${p.number}`, `origin/${p.head}`)
      g(tmp, 'push', '-q', 'origin', p.base)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    p.merged = true
    p.state = 'closed'
  }

  const server: Server = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const url = new URL(req.url ?? '/', 'http://x')
    requests.push({ method: req.method ?? '', path: url.pathname + url.search, auth: req.headers.authorization })
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    // TigerMilk looks for its own new version without a token, as anyone can on a public repository.
    const compare = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/compare\/(\w+)\.\.\.(\w+)$/)
    if (compare && opts.repos[compare[1]]) {
      const lines = g(opts.repos[compare[1]], 'log', '--reverse', '--format=%H%x09%P%x09%s', `${compare[2]}..${compare[3]}`).split('\n').filter(Boolean)
      return reply(200, { commits: lines.map((l) => l.split('\t')).map(([sha, parents, message]) => ({ sha, parents: parents.split(' '), commit: { message } })) })
    }
    const file = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/)
    if (file && opts.repos[file[1]]) return res.end(g(opts.repos[file[1]], 'show', `${url.searchParams.get('ref')}:${file[2]}`))
    const token = req.headers.authorization?.replace('Bearer ', '') ?? ''
    const who: FakeAccount | undefined = token === opts.token ? { login: 'me', write: Object.keys(opts.repos) } : opts.others?.[token]
    if (!who) return reply(401, { message: 'Bad credentials' })
    // Like GitHub: what you may not see isn't there, what you may only see can't be changed.
    const about = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)/)?.[1]
    if (about && !who.write.includes(about)) {
      if (!who.read?.includes(about)) return reply(404, { message: 'Not Found' })
      if (req.method !== 'GET') return reply(403, { message: 'Resource not accessible by personal access token' })
    }
    const repoJson = (slug: string) => ({ full_name: slug, private: true, clone_url: opts.repos[slug], default_branch: 'main' })
    if (url.pathname === '/user') return reply(200, { login: who.login })
    if (url.pathname === '/user/repos') return reply(200, [...who.write, ...(who.read ?? [])].map(repoJson))
    const one = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)$/)
    if (one && opts.repos[one[1]]) return reply(200, repoJson(one[1]))
    const m = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/pulls(?:\/(\d+))?(\/merge)?$/)
    if (!m || !opts.repos[m[1]]) return reply(404, { message: 'Not Found' })
    const slug = m[1]
    const list = pulls.get(slug) ?? []
    const pr = m[2] ? list.find((p) => p.number === Number(m[2])) : undefined
    if (m[2] && !pr) return reply(404, { message: 'Not Found' })
    try {
      if (req.method === 'GET' && pr) return reply(200, json(pr, slug))
      if (req.method === 'GET') {
        const head = url.searchParams.get('head')?.split(':')[1]
        return reply(200, list.filter((p) => p.state === 'open' && (!head || p.head === head)).map((p) => json(p, slug)))
      }
      if (req.method === 'POST' && !m[2]) {
        const b = JSON.parse(body)
        if (list.some((p) => p.state === 'open' && p.head === b.head)) return reply(422, { message: 'A pull request already exists' })
        return reply(201, json(addPull(slug, b), slug))
      }
      if (req.method === 'PUT' && pr && m[3]) {
        if (pr.merged || pr.state === 'closed') return reply(405, { message: 'Pull Request is not mergeable' })
        merge(slug, pr, JSON.parse(body).merge_method)
        return reply(200, { merged: true })
      }
    } catch (e) {
      return reply(422, { message: (e as Error).message })
    }
    reply(404, { message: 'Not Found' })
  })

  /** Simulate someone closing the PR on GitHub without merging. */
  function closePull(slug: string, n: number) {
    const p = pulls.get(slug)?.find((x) => x.number === n)
    if (p) p.state = 'closed'
  }

  return new Promise<{ url: string; pulls: Map<string, FakePull[]>; requests: typeof requests; addPull: typeof addPull; closePull: typeof closePull; close: () => Promise<void> }>((resolve) => {
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      resolve({ url: `http://127.0.0.1:${port}`, pulls, requests, addPull, closePull, close: () => new Promise((r) => server.close(() => r())) })
    })
  })
}

if (import.meta.main) {
  const [port, token, ...pairs] = process.argv.slice(2)
  const repos = Object.fromEntries(pairs.map((p) => p.split('=') as [string, string]))
  const gh = await startFakeGitHub({ repos, token, port: Number(port) })
  console.log(`fake github on ${gh.url}`)
}
