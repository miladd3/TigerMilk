// M2 + M3 against a real server process: pipeline stages, gates, worktrees, limit pause/resume,
// on_limit modes, verify, PR creation on the fake GitHub, merge, restart recovery, config editing.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addOrigin, git, makeRepo, startServer, waitFor, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'
import type { Review, Task, TaskDetail, ConfigDoc, RunEvent } from '../../shared/types.ts'

const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))

function yaml(over: { verify?: string[]; onLimit?: string; maxRetries?: number; host?: string; review?: string; specGate?: boolean; codeReview?: string; reserve?: string } = {}) {
  return `version: 1
agents:
  default: claude
  spec: claude
  implement: claude
  review: ${over.review ?? 'claude'}
limits:
  max_parallel_runs: 2
  reserve_for_review: ${over.reserve ?? '85%'}
  on_limit: ${over.onLimit ?? 'wait'}
  api_key_monthly_cap: 5
  max_retries: ${over.maxRetries ?? 2}
importance:
  - path: "src/billing/**/*.test.*"
    class: boring
  - path: "src/billing/**"
    class: important
  - default: boring
gates:
  spec_approval: ${over.specGate ?? true}
  code_review: ${over.codeReview ?? 'important_only'}
  merge: human
verify:
  commands: ${JSON.stringify(over.verify ?? ['test -f src/billing/feature.ts'])}
git:
  host: ${over.host ?? 'none'}
  branch_prefix: factory/
`
}

async function setup(cfg: Parameters<typeof yaml>[0] = {}, env: Record<string, string> = {}) {
  const repo = makeRepo({ 'factory.yaml': yaml(cfg), 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n', 'README.md': '# shop\n' })
  const s = await startServer(env)
  servers.push(s)
  const r = await s.api('POST', '/api/repos', { path: repo })
  return { s, repo, repoId: r.id as number }
}

const task = (s: TestServer, id: number) => s.api<TaskDetail>('GET', `/api/tasks/${id}`)
const until = (s: TestServer, id: number, state: string, ms = 15_000) =>
  waitFor(async () => {
    const t = await task(s, id)
    return t.state === state && t
  }, ms, () => `task ${id} never reached ${state}\n${s.output().slice(-2000)}`)

async function approveReview(s: TestServer, key: string) {
  // Approve waits for the AI pass that may flag more files as important.
  const r = await waitFor(async () => {
    const x = await s.api<Review>('GET', `/api/reviews/${key}`)
    return x.aiStatus !== 'pending' && x
  })
  for (const f of r.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${key}/files`, { path: f.path, reviewed: true })
  return s.api<Review>('POST', `/api/reviews/${key}/decision`, { decision: 'approved' })
}

test('happy path with GitHub: spec gate → implement in worktree → verify → review → PR → merge', async () => {
  const { s, repo, repoId } = await setup({ host: 'github', review: 'codex' }, {})
  const bare = addOrigin(repo)
  git(repo, 'push', '-q', 'origin', 'main')
  const gh = await startFakeGitHub({ repos: { 'me/shop': bare }, token: 'tok' })
  after(() => gh.close())
  // The server needs the fake GitHub's URL: restart it pointed there.
  await s.stop()
  const s2 = await startServer({ FACTORY_DATA_DIR: s.dataDir, FACTORY_GITHUB_API: gh.url, GITHUB_TOKEN: 'tok' })
  servers.push(s2)
  await s2.api('PATCH', `/api/repos/${repoId}`, { github: 'me/shop' })

  const t = await s2.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature to billing', body: 'Compute a value.', start: true })
  let d = await until(s2, t.id, 'awaiting_spec_approval')
  assert.equal(d.spec?.goal, 'Add the feature described in the task.')
  assert.deepEqual(d.spec?.touchMap.map((x) => x.class), ['important', 'boring'])

  // Changes requested on the spec → speccing again with the feedback.
  await s2.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'changes_requested', comment: 'Also handle refunds' })
  d = await until(s2, t.id, 'awaiting_spec_approval')
  assert.match(s2.calls().filter((c) => c.kind === 'spec')[1].prompt, /Also handle refunds/)

  await s2.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  d = await until(s2, t.id, 'awaiting_review')
  assert.equal(d.branch, `factory/${t.id}-add-feature-to-billing`)
  assert.ok(d.worktree && existsSync(d.worktree))
  assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main', 'the main checkout is untouched')
  const impl = s2.calls().find((c) => c.kind === 'implement')
  assert.equal(impl.cwd, d.worktree, 'the agent ran in the task worktree')
  assert.ok(impl.args.includes('Edit') && impl.args.includes('Bash'))
  assert.equal(d.verify?.ok, true)
  assert.equal(d.verify?.commands[0].command, 'test -f src/billing/feature.ts')
  assert.equal(d.verify?.ai?.provider, 'codex', 'second opinion from the review agent')
  assert.ok(s2.calls().some((c) => c.provider === 'codex' && c.kind === 'review'))

  // The review shows what was asked for, matched to the commit Factory made.
  const rv = await waitFor(async () => {
    const x = await s2.api<Review>('GET', `/api/reviews/${d.reviewKey}`)
    return x.scopeStatus === 'done' && x
  })
  assert.equal(rv.promptSource, 'task')
  assert.deepEqual(rv.prompts.map((p) => [p.id, p.text, p.agent, p.files]), [['P1', 'Add feature to billing\n\nCompute a value.\n\nAlso handle refunds', 'claude', 2]])
  const feature = rv.files.find((f) => f.path === 'src/billing/feature.ts')!
  assert.deepEqual([feature.ask?.blocks, feature.ask?.fromAgent, feature.ask?.scope?.asked], [{ B1: 'P1' }, 1, true])
  assert.match(s2.calls().find((c) => c.kind === 'scope').prompt, /The spec they approved/)

  await approveReview(s2, d.reviewKey!)
  d = await until(s2, t.id, 'ready_to_merge')
  assert.equal(d.pr?.number, 1)
  assert.equal(git(bare, 'rev-parse', d.branch!), git(repo, 'rev-parse', d.branch!), 'branch pushed')
  assert.match(gh.pulls.get('me/shop')![0].body, /Acceptance criteria/)

  await s2.api('POST', `/api/tasks/${t.id}/merge`)
  d = await task(s2, t.id)
  assert.equal(d.state, 'done')
  assert.ok(!existsSync(join(s2.dataDir, 'worktrees', `task-${t.id}`)), 'worktree removed')
  assert.match(git(bare, 'log', '-1', '--format=%s', 'main'), /Merge pull request #1/)
  assert.deepEqual(d.approvals.map((a) => `${a.gate}:${a.decision}`),
    ['spec_approval:changes_requested', 'spec_approval:approved', 'code_review:approved', 'merge:approved'])
})

test('plan limit: run pauses, then resumes the same session at the reset time (SPEC §8.2)', async () => {
  const { s, repoId } = await setup({ specGate: false })
  s.script([{ kind: 'implement', nth: 1, action: 'limit', resetInMs: 1500 }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Limited', start: true })
  const paused = await waitFor(async () => {
    const d = await task(s, t.id)
    return d.limitUntil && d.runs[0]?.status === 'waiting_limit' && d
  })
  assert.equal(paused.state, 'implementing', 'the task stays in its stage')
  const usage = await s.api('GET', '/api/usage')
  assert.ok(usage.providers.find((p: any) => p.provider === 'claude').pausedUntil > Date.now())

  const d = await until(s, t.id, 'awaiting_review')
  const impls = s.calls().filter((c) => c.kind === 'implement')
  assert.equal(impls.length, 2)
  assert.equal(impls[1].resume, impls[0].session, 'resumed the same session')
  assert.match(impls[1].prompt, /paused by a usage limit/)
  const run = d.runs.find((r) => r.stage === 'implement')!
  assert.equal(run.attempt, 0, 'a limit pause is not counted as a retry')
  const events = await s.api<RunEvent[]>('GET', `/api/runs/${run.id}/events`)
  assert.ok(events.some((e) => /Paused until/.test(e.text)))
  assert.ok(events.some((e) => /Resuming implement/.test(e.text)))
  assert.match(s.output(), /\[notify\] Paused for plan limit/)
  assert.match(s.output(), /\[notify\] Resumed/)
})

test('codex at the plan limit pauses and resumes its own thread', async () => {
  const { s, repo, repoId } = await setup({ specGate: false })
  writeFileSync(join(repo, 'factory.yaml'), readFileSync(join(repo, 'factory.yaml'), 'utf8').replace('implement: claude', 'implement: codex'))
  s.script([{ kind: 'implement', nth: 1, action: 'limit', resetInMs: 1500 }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Codex limited', start: true })
  await waitFor(async () => (await task(s, t.id)).runs.some((r) => r.status === 'waiting_limit' && r.agent === 'codex'))
  await until(s, t.id, 'awaiting_review')
  const impl = s.calls().filter((c) => c.kind === 'implement')
  assert.deepEqual(impl.map((c) => c.provider), ['codex', 'codex'])
  assert.ok(impl[1].resume, 'the second turn ran on a resumed thread (thread/resume)')
})

test('plan limit without a reset time waits with a growing gap', async () => {
  const { s, repoId } = await setup({ specGate: false })
  s.script([{ kind: 'spec', nth: 1, action: 'limit' }, { kind: 'spec', nth: 2, action: 'limit' }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'No reset time', start: true })
  await until(s, t.id, 'awaiting_review')
  const specs = s.calls().filter((c) => c.kind === 'spec')
  assert.equal(specs.length, 3)
})

test('real errors retry with backoff up to max_retries, then the task fails; Retry restarts it', async () => {
  const { s, repoId } = await setup({ specGate: false, maxRetries: 1 })
  s.script([{ kind: 'spec', nth: 1, action: 'error' }, { kind: 'spec', nth: 2, action: 'error' }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Flaky', start: true })
  const d = await until(s, t.id, 'failed')
  assert.match(d.error!, /spec failed/)
  assert.equal(s.calls().filter((c) => c.kind === 'spec').length, 2)
  await s.api('POST', `/api/tasks/${t.id}/retry`)
  await until(s, t.id, 'awaiting_review')
})

test('agent question → blocked → human answers → implementing continues with the answer', async () => {
  const { s, repoId } = await setup({ specGate: false })
  s.script([{ kind: 'implement', nth: 1, action: 'question' }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Ask me', start: true })
  const d = await until(s, t.id, 'blocked')
  assert.equal(d.question, 'Should refunds also be retried?')
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/answer`, { answer: '' })).status, 400)
  await s.api('POST', `/api/tasks/${t.id}/answer`, { answer: 'No, only charges.' })
  await until(s, t.id, 'awaiting_review')
  assert.match(s.calls().filter((c) => c.kind === 'implement')[1].prompt, /No, only charges\./)
})

test('failing verify goes back to implement with the output; gives up after max_retries', async () => {
  const { s, repoId } = await setup({ specGate: false, maxRetries: 1, verify: ['echo "1 test failed" && exit 3'] })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Never green', start: true })
  const d = await until(s, t.id, 'failed')
  assert.match(d.error!, /Verify failed 2 times/)
  const impls = s.calls().filter((c) => c.kind === 'implement')
  assert.equal(impls.length, 2)
  assert.match(impls[1].prompt, /1 test failed/)
  assert.equal(d.verify?.commands[0].exitCode, 3)
})

test('AI review blockers also send the task back to implement', async () => {
  const { s, repoId } = await setup({ specGate: false })
  s.script([{ kind: 'review', nth: 1, action: 'fail_review' }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Second opinion', start: true })
  await until(s, t.id, 'awaiting_review')
  assert.match(s.calls().filter((c) => c.kind === 'implement')[1].prompt, /No test for n = 0/)
})

test('code review "request changes" sends feedback to the agent; a new review follows', async () => {
  const { s, repoId } = await setup({ specGate: false })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Review loop', start: true })
  let d = await until(s, t.id, 'awaiting_review')
  const firstKey = d.reviewKey
  await s.api('POST', `/api/reviews/${firstKey}/decision`, { decision: 'changes_requested', comment: 'Rename helper to double' })
  d = await waitFor(async () => {
    const x = await task(s, t.id)
    return x.state === 'awaiting_review' && x.reviewKey !== firstKey && x
  })
  assert.match(s.calls().filter((c) => c.kind === 'implement')[1].prompt, /Rename helper to double/)
  await approveReview(s, d.reviewKey!)
  d = await until(s, t.id, 'ready_to_merge')
  assert.equal(d.pr, undefined, 'local repo: no PR')
})

test('local merge: merges into base when it is checked out and clean', async () => {
  const { s, repo, repoId } = await setup({ specGate: false, codeReview: 'off' })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Local merge', start: true })
  const d = await until(s, t.id, 'ready_to_merge')
  await s.api('POST', `/api/tasks/${t.id}/merge`)
  assert.equal((await task(s, t.id)).state, 'done')
  assert.ok(existsSync(join(repo, 'src/billing/feature.ts')))
  assert.match(git(repo, 'log', '-1', '--format=%s'), new RegExp(`Merge ${d.branch}`))
})

test('on_limit: switch_agent continues the stage on codex', async () => {
  const { s, repoId } = await setup({ specGate: false, onLimit: 'switch_agent' })
  s.script([{ kind: 'implement', nth: 1, action: 'limit', resetInMs: 60_000 }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Switch', start: true })
  const d = await until(s, t.id, 'awaiting_review')
  const impl = s.calls().filter((c) => c.kind === 'implement')
  assert.deepEqual(impl.map((c) => c.provider), ['claude', 'codex'])
  assert.ok(d.runs.some((r) => r.agent === 'codex' && r.stage === 'implement' && r.status === 'done'))
})

test('on_limit: api_key continues on the key, and counts its cost', async () => {
  const { s, repoId } = await setup({ specGate: false, onLimit: 'api_key' }, { FACTORY_ANTHROPIC_API_KEY: 'sk-test-not-real' })
  s.script([{ kind: 'implement', nth: 1, action: 'limit', resetInMs: 60_000 }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Key', start: true })
  await until(s, t.id, 'awaiting_review')
  const impl = s.calls().filter((c) => c.kind === 'implement')
  assert.deepEqual(impl.map((c) => c.apiKey), [false, true])
  assert.equal(impl[1].resume, impl[0].session)
  assert.ok((await s.api('GET', '/api/usage')).apiKeySpendUsd > 0)
  assert.ok(s.calls().filter((c) => c.kind !== 'implement').every((c) => !c.apiKey), 'plan runs never use the key')
})

test('reserve_for_review: background runs stop at the reserve, interactive calls still run', async () => {
  const { s, repo, repoId } = await setup({ specGate: false })
  s.control({ utilization: 0.9 })
  git(repo, 'checkout', '-q', '-b', 'side')
  ;(await import('node:fs')).writeFileSync(join(repo, 'src/billing/charge.ts'), 'export function charge() {\n  return 2\n}\n')
  git(repo, 'commit', '-qam', 'side')
  git(repo, 'checkout', '-q', 'main')
  const r = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'side' })
  // An interactive call reports 90% usage.
  await s.api('POST', `/api/reviews/${r.key}/notes`, { path: 'src/billing/charge.ts' })
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Held back', start: true })
  await new Promise((res) => setTimeout(res, 800))
  assert.equal(s.calls().filter((c) => c.kind === 'spec').length, 0, 'spec run waits')
  assert.equal((await task(s, t.id)).runs[0].status, 'queued')
  // Usage drops (new window): the next report lets it go.
  s.control({ utilization: 0.1 })
  const f = await s.api('POST', `/api/reviews/${r.key}/ask`, { file: 'src/billing/charge.ts', symbol: 'charge', question: 'what?' })
  assert.equal(f.messages.length, 2)
  await until(s, t.id, 'awaiting_review')
})

test('a run interrupted by a restart is picked up again', async () => {
  const { s, repoId } = await setup({ specGate: true })
  s.script([{ kind: 'spec', nth: 1, sleepMs: 5000 }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Restart', start: true })
  await waitFor(() => s.calls().some((c) => c.kind === 'spec'))
  await s.stop()
  const s2 = await startServer({ FACTORY_DATA_DIR: s.dataDir })
  servers.push(s2)
  const d = await until(s2, t.id, 'awaiting_spec_approval')
  assert.equal(d.runs[0].status, 'done')
})

test('factory.yaml editor: form save keeps comments, bad input is refused, commit is explicit', async () => {
  const { s, repo, repoId } = await setup()
  let doc = await s.api<ConfigDoc>('GET', `/api/repos/${repoId}/config`)
  assert.equal(doc.source, 'worktree')
  assert.equal(doc.gitStatus, '')
  doc.config.limits.max_parallel_runs = 3
  doc.config.verify.commands = ['npm test', 'npm run lint']
  doc = await s.api<ConfigDoc>('PUT', `/api/repos/${repoId}/config`, { config: doc.config })
  const text = readFileSync(join(repo, 'factory.yaml'), 'utf8')
  assert.match(text, /max_parallel_runs: 3/)
  assert.match(text, /- npm run lint/)
  assert.equal(doc.gitStatus, 'M', 'written, not committed')

  const bad = await s.raw('PUT', `/api/repos/${repoId}/config`, { text: 'gates:\n  code_review: sometimes\n' })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /gates.code_review/)
  assert.match(readFileSync(join(repo, 'factory.yaml'), 'utf8'), /max_parallel_runs: 3/, 'nothing written')

  doc = await s.api<ConfigDoc>('PUT', `/api/repos/${repoId}/config`, { text: doc.text.replace('max_retries: 2', 'max_retries: 4'), commit: true })
  assert.equal(doc.config.limits.max_retries, 4)
  assert.equal(doc.gitStatus, '')
  assert.equal(git(repo, 'log', '-1', '--format=%s'), 'factory: update factory.yaml')
})

test('state rules: actions in the wrong state are refused with 409', async () => {
  const { s, repoId } = await setup()
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Idle' })
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/merge`)).status, 409)
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })).status, 409)
  assert.equal((await s.raw('POST', '/api/tasks', { repoId, title: '' })).status, 400)
  await s.api('DELETE', `/api/tasks/${t.id}`)
  assert.equal((await s.raw('GET', `/api/tasks/${t.id}`)).status, 404)
})
