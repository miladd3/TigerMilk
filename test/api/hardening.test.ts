// Regression tests for problems found by the independent milestone reviews.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import { addOrigin, git, makeRepo, makeShop, startServer, tmp, waitFor, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'
import type { AskThread, Review, Task, TaskDetail } from '../../shared/types.ts'

const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))
async function server(env: Record<string, string> = {}) {
  const s = await startServer(env)
  servers.push(s)
  return s
}
const YAML = (extra = '') => `version: 1
importance:
  - path: "src/**"
    class: important
  - default: boring
  - ai_flags: true
gates: { spec_approval: false, code_review: important_only, merge: human }
git: { host: none, branch_prefix: tigermilk/ }
${extra}`
const task = (s: TestServer, id: number) => s.api<TaskDetail>('GET', `/api/tasks/${id}`)
const until = (s: TestServer, id: number, state: string) =>
  waitFor(async () => (await task(s, id)).state === state && (await task(s, id)), 15_000, () => `never reached ${state}\n${s.output().slice(-1500)}`)

/** Raw HTTP, so the test controls the exact path and headers. */
function rawGet(url: string, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    request({ host: u.hostname, port: u.port, path, headers }, (res) => { res.resume(); resolve(res.statusCode!) }).on('error', reject).end()
  })
}

test('malformed URLs and directory paths do not crash the server', async () => {
  const s = await server()
  assert.equal(await rawGet(s.url, '/%E0%A4%A'), 400)
  assert.equal(await rawGet(s.url, '/assets'), (await rawGet(s.url, '/')))
  assert.equal(await rawGet(s.url, '/api/usage'), 200, 'still alive')
})

test('cross-site requests are refused: non-JSON writes, foreign Origin, unknown Host without a password', async () => {
  const s = await server()
  const repo = makeShop()
  const body = JSON.stringify({ repo, base: 'main', head: 'tigermilk/retry-charges' })
  const plain = await fetch(`${s.url}/api/reviews`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body })
  assert.equal(plain.status, 403)
  const foreign = await fetch(`${s.url}/api/reviews`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body })
  assert.equal(foreign.status, 403)
  assert.equal(await rawGet(s.url, '/api/repos', { host: 'evil.example' }), 403, 'DNS rebinding host')
  assert.equal(await rawGet(s.url, '/api/repos', { host: 'box.tail1234.ts.net' }), 200, 'Tailscale name')
  const ok = await fetch(`${s.url}/api/reviews`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.url }, body })
  assert.equal(ok.status, 200)
})

test('an out-of-date review of a task cannot approve the newer code', async () => {
  const s = await server()
  const repo = makeRepo({ 'tigermilk.yaml': YAML(), 'src/a.ts': 'export const a = 1\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Two versions', start: true })
  const v1 = (await until(s, t.id, 'awaiting_review')).reviewKey!
  await s.api('POST', `/api/reviews/${v1}/decision`, { decision: 'changes_requested', comment: 'again' })
  const v2 = await waitFor(async () => { const d = await task(s, t.id); return d.state === 'awaiting_review' && d.reviewKey !== v1 && d.reviewKey })
  await waitFor(async () => (await s.api<Review>('GET', `/api/reviews/${v1}`)).aiStatus !== 'pending')
  const r1 = await s.api<Review>('GET', `/api/reviews/${v1}`)
  for (const f of r1.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${v1}/files`, { path: f.path, reviewed: true })
  const stale = await s.raw('POST', `/api/reviews/${v1}/decision`, { decision: 'approved' })
  assert.equal(stale.status, 409)
  assert.equal((await task(s, t.id)).state, 'awaiting_review')
  assert.equal((await task(s, t.id)).reviewKey, v2)
  assert.ok(!(await task(s, t.id)).approvals.some((a) => a.gate === 'code_review' && a.decision === 'approved'), 'no approval recorded')
})

test('spec decisions are validated before anything is recorded', async () => {
  const s = await server()
  const repo = makeRepo({ 'tigermilk.yaml': YAML().replace('spec_approval: false', 'spec_approval: true'), 'src/a.ts': 'export const a = 1\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Spec', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/spec`, { decision: 'changes_requested' })).status, 400)
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/spec`, { decision: 'whatever', comment: 'x' })).status, 400)
  assert.deepEqual((await task(s, t.id)).approvals, [])
})

test('a tigermilk.yaml with problems blocks starting a task', async () => {
  const s = await server()
  const repo = makeRepo({ 'tigermilk.yaml': YAML('verify:\n  commands: "npm test"\n'), 'src/a.ts': 'x\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const res = await s.raw('POST', '/api/tasks', { repoId, title: 'Bad config', start: true })
  assert.equal(res.status, 400)
  assert.match(res.body.error, /verify.commands/)
})

test('agents and verify commands never see TigerMilk secrets', async () => {
  const s = await server({ GITHUB_TOKEN: 'ghp_secret_value', TIGERMILK_PASSWORD: 'pw', TIGERMILK_ANTHROPIC_API_KEY: 'sk-secret' })
  const auth = { authorization: `Basic ${Buffer.from('x:pw').toString('base64')}` }
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(s.url + path, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    return r.json()
  }
  const repo = makeRepo({ 'tigermilk.yaml': YAML('verify:\n  commands: ["env > env-dump.txt"]\n'), 'src/a.ts': 'x\n' })
  const { id: repoId } = await call('POST', '/api/repos', { path: repo })
  const t = await call('POST', '/api/tasks', { repoId, title: 'Leak?', start: true })
  const d = await waitFor(async () => { const x = await call('GET', `/api/tasks/${t.id}`); return x.state === 'awaiting_review' && x })
  const dump = readFileSync(join(d.worktree, 'env-dump.txt'), 'utf8')
  assert.ok(!dump.includes('ghp_secret_value') && !dump.includes('sk-secret') && !/TIGERMILK_PASSWORD/.test(dump))
  assert.ok(s.calls().every((c) => c.secretEnv.length === 0), JSON.stringify(s.calls().map((c) => c.secretEnv)))
})

test('verify timeout kills the whole process group', async () => {
  const s = await server({ TIGERMILK_VERIFY_TIMEOUT_MS: '1500' })
  const repo = makeRepo({ 'tigermilk.yaml': YAML('limits: { max_retries: 0 }\nverify:\n  commands: ["sleep 30 & sleep 30; echo late"]\n'), 'src/a.ts': 'x\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const started = Date.now()
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Hangs', start: true })
  const d = await until(s, t.id, 'failed')
  assert.ok(Date.now() - started < 12_000, `took ${Date.now() - started} ms`)
  assert.match(d.verify!.commands[0].output, /timed out/)
})

test('a CLI that exits without reading its prompt does not crash the server', async () => {
  const bin = join(tmp('tigermilk-bin-'), 'claude')
  writeFileSync(bin, '#!/bin/sh\nif [ "$1" = auth ]; then echo \'{"loggedIn":true}\'; exit 0; fi\nexit 1\n')
  chmodSync(bin, 0o755)
  const s = await server({ TIGERMILK_CLAUDE_BIN: bin })
  const r = await s.api<Review>('POST', '/api/reviews', { repo: makeShop(), base: 'main', head: 'tigermilk/retry-charges' })
  await waitFor(async () => (await s.api<Review>('GET', `/api/reviews/${r.key}`)).aiStatus === 'error')
  assert.equal(s.proc.exitCode, null, 'server still running')
})

test('two questions on one Ask thread at once keep both answers', async () => {
  const s = await server()
  const r = await s.api<Review>('POST', '/api/reviews', { repo: makeShop(), base: 'main', head: 'tigermilk/retry-charges' })
  const first = await s.api<AskThread>('POST', `/api/reviews/${r.key}/ask`, { file: 'src/billing/charge.ts', symbol: 'chargeCard', question: 'Q0' })
  await Promise.all(['Q1', 'Q2'].map((q) => s.api('POST', `/api/reviews/${r.key}/ask`, { threadId: first.id, file: 'src/billing/charge.ts', symbol: 'chargeCard', question: q })))
  const [thread] = await s.api<AskThread[]>('GET', `/api/reviews/${r.key}/threads`)
  assert.equal(thread.messages.length, 6)
  assert.deepEqual(thread.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
})

test('a PR closed on GitHub without merging fails the task visibly', async () => {
  const repo = makeRepo({ 'tigermilk.yaml': YAML().replace('host: none', 'host: github').replace('code_review: important_only', 'code_review: off'), 'src/a.ts': 'x\n' })
  const bare = addOrigin(repo)
  git(repo, 'push', '-q', 'origin', 'main')
  const gh = await startFakeGitHub({ repos: { 'me/r': bare }, token: 't' })
  after(() => gh.close())
  const s = await server({ TIGERMILK_GITHUB_API: gh.url, GITHUB_TOKEN: 't', TIGERMILK_PR_POLL_MS: '2000' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  await s.api('PATCH', `/api/repos/${repoId}`, { github: 'me/r' })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Closed', start: true })
  const d = await until(s, t.id, 'ready_to_merge')
  gh.closePull('me/r', d.pr!.number)
  // Merging a closed PR is refused, and the poller moves the task to failed with the reason.
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/merge`)).status, 502)
  const failed = await until(s, t.id, 'failed')
  assert.match(failed.error!, /closed on GitHub without merging/)
})

test('deleting a task removes its branch, and ids are not reused', async () => {
  const s = await server()
  const repo = makeRepo({ 'tigermilk.yaml': YAML(), 'src/a.ts': 'x\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Same title', start: true })
  const d = await until(s, t.id, 'awaiting_review')
  await s.api('DELETE', `/api/tasks/${t.id}`)
  assert.equal(git(repo, 'branch', '--list', d.branch!), '')
  const t2 = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Same title' })
  assert.notEqual(t2.id, t.id)
  assert.ok(!existsSync(d.worktree!))
})

test('an agent that answers but leaves a command running does not hold the task', async () => {
  const s = await server()
  s.script([{ kind: 'implement', action: 'linger' }])
  const repo = makeRepo({ 'tigermilk.yaml': YAML(), 'src/a.ts': 'x\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Forgets a background job', start: true })
  await until(s, t.id, 'awaiting_review')
  const pids = readFileSync(join(s.agentDir, 'linger.pid'), 'utf8').split(' ').map(Number)
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  await waitFor(() => pids.every((p) => !alive(p)), 8000, () => `still running: ${pids.filter(alive)}`)
})

test('a running task says when its agent last did something', async () => {
  const s = await server()
  s.script([{ kind: 'implement', sleepMs: 3000 }])
  const repo = makeRepo({ 'tigermilk.yaml': YAML(), 'src/a.ts': 'x\n' })
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Slow one', start: true })
  const run = await waitFor(async () => (await task(s, t.id)).runs.find((r) => r.stage === 'implement' && r.status === 'running'))
  assert.ok(run.lastActivityAt && Date.now() - Date.parse(run.lastActivityAt) < 10_000)
  await until(s, t.id, 'awaiting_review')
  assert.equal((await task(s, t.id)).runs.find((r) => r.stage === 'implement')!.lastActivityAt, undefined, 'only while running')
})
