// A fresh server: setup code, password, sessions, connecting claude and GitHub, cloning.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addOrigin, git, makeRepo, startServer, waitFor, writeFiles, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'
import type { GithubAccount } from '../../shared/types.ts'

const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))
async function server(env: Record<string, string> = {}) {
  const s = await startServer({ GITHUB_TOKEN: '', GH_TOKEN: '', ...env })
  servers.push(s)
  return s
}
async function call(s: TestServer, method: string, path: string, body?: unknown, token?: string) {
  const r = await fetch(s.url + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  })
  return { status: r.status, body: (await r.json()) as any, headers: r.headers }
}
const code = (s: TestServer) => readFileSync(join(s.dataDir, 'setup-code'), 'utf8').trim()

test('a fresh server is locked until the setup code is entered, and only once', async () => {
  const s = await server({ TIGERMILK_SETUP: '1' })
  assert.equal((await call(s, 'GET', '/api/auth')).body.state, 'setup')
  const locked = await call(s, 'GET', '/api/repos')
  assert.equal(locked.status, 401)
  assert.equal(locked.headers.get('www-authenticate'), null, 'no browser popup')
  assert.equal((await call(s, 'GET', '/api/events')).status, 401)
  assert.equal((await call(s, 'POST', '/api/auth/login', { password: '' })).status, 409)
  assert.equal((await call(s, 'POST', '/api/auth/setup', { code: 'AAAA-AAAA', password: 'long enough' })).status, 403)
  assert.equal((await call(s, 'POST', '/api/auth/setup', { code: code(s), password: 'short' })).status, 400)

  const typed = code(s).toLowerCase().replace('-', ' ')
  const { status, body } = await call(s, 'POST', '/api/auth/setup', { code: typed, password: 'long enough' })
  assert.equal(status, 200)
  assert.equal((await call(s, 'GET', '/api/repos', undefined, body.token)).status, 200)
  assert.ok(!existsSync(join(s.dataDir, 'setup-code')))
  assert.equal((await call(s, 'POST', '/api/auth/setup', { code: typed, password: 'another one' })).status, 409)

  assert.equal((await call(s, 'GET', '/api/auth')).body.state, 'login')
  const second = await call(s, 'POST', '/api/auth/login', { password: 'long enough' })
  assert.equal(second.status, 200)
  await call(s, 'POST', '/api/auth/logout', {}, body.token)
  assert.equal((await call(s, 'GET', '/api/repos', undefined, body.token)).status, 401, 'signed out')
  assert.equal((await call(s, 'GET', '/api/repos', undefined, second.body.token)).status, 200, 'other device stays in')
})

test('wrong passwords are limited', async () => {
  const s = await server({ TIGERMILK_PASSWORD: 'secret password' })
  for (let i = 0; i < 10; i++) assert.equal((await call(s, 'POST', '/api/auth/login', { password: `no${i}` })).status, 403)
  assert.equal((await call(s, 'POST', '/api/auth/login', { password: 'secret password' })).status, 429)
})

test('without a password or setup the local server stays open', async () => {
  const s = await server()
  assert.deepEqual((await call(s, 'GET', '/api/auth')).body, { state: 'ok', password: false })
  assert.equal((await call(s, 'GET', '/api/repos')).status, 200)
})

test('claude is signed in on the server, and the page only says how', async () => {
  const s = await server({ FAKE_CLAUDE_LOGGED_OUT: '1' })
  const { claude, claudeLogin } = await s.api('GET', '/api/connect')
  assert.equal(claude, false)
  assert.match(claudeLogin, /fake-claude\.ts auth login$/)
  for (const path of ['/api/connect/claude', '/api/connect/claude/code']) assert.equal((await call(s, 'POST', path, { code: 'x' })).status, 404)
  writeFileSync(join(s.agentDir, 'logged-in'), '')
  assert.equal((await s.api('GET', '/api/connect')).claude, true)
})

test('a server where claude is already signed in has nothing to do', async () => {
  const s = await server({ TIGERMILK_INSTALL: 'docker' })
  const c = await s.api('GET', '/api/connect')
  assert.equal(c.claude, true)
  assert.equal(c.claudeLogin, undefined)
})

test('in Docker the sign-in runs inside the container', async () => {
  const s = await server({ FAKE_CLAUDE_LOGGED_OUT: '1', TIGERMILK_INSTALL: 'docker' })
  assert.match((await s.api('GET', '/api/connect')).claudeLogin, /^sudo docker exec -it \S+ claude auth login$/)
})

test('GitHub: the token is checked and kept private, and clones follow origin', async () => {
  const src = makeRepo({ 'a.txt': 'one\n' })
  const bare = addOrigin(src)
  const gh = await startFakeGitHub({ repos: { 'me/app': bare }, token: 'github_pat_good' })
  after(() => gh.close())
  const s = await server({ TIGERMILK_GITHUB_API: gh.url })
  assert.equal((await call(s, 'POST', '/api/connect/github', { token: 'github_pat_bad' })).status, 502)
  assert.deepEqual((await s.api('GET', '/api/connect')).github, [])
  assert.deepEqual((await s.api('POST', '/api/connect/github', { token: 'github_pat_good' })).github.map((a: GithubAccount) => a.login), ['me'])
  assert.equal(statSync(join(s.dataDir, 'github-token')).mode & 0o777, 0o600)
  assert.ok(!readFileSync(join(s.dataDir, 'tigermilk.db')).includes('github_pat_good') && !s.output().includes('github_pat_good'))

  assert.deepEqual(await s.api('GET', '/api/connect/github/repos'), [{ slug: 'me/app', private: true }])
  for (const bad of ['../x', 'me/..', 'nope', 'me/app;ls']) assert.equal((await call(s, 'POST', '/api/repos/clone', { slug: bad })).status, 400, bad)
  const [repo, again] = await Promise.all([s.api('POST', '/api/repos/clone', { slug: 'https://github.com/me/app.git' }), s.api('POST', '/api/repos/clone', { slug: 'me/app' })])
  assert.equal(repo.id, again.id)
  assert.equal(repo.github, 'me/app')
  assert.equal(repo.path, join(s.dataDir, 'repos/me/app'))

  writeFiles(src, { 'a.txt': 'two\n' })
  git(src, 'commit', '-qam', 'two')
  git(src, 'push', '-q', 'origin', 'main')
  await s.api('POST', '/api/tasks', { repoId: repo.id, title: 'Anything', start: true })
  await waitFor(() => readFileSync(join(repo.path, 'a.txt'), 'utf8') === 'two\n')
})
