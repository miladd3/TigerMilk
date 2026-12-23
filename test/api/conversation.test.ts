// The task as a conversation: messages that steer the agent, spec edits and locks, review fixes,
// follow-up tasks, live notes and changed files, and the preview. Real server, fake CLIs, throwaway repos.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeRepo, startServer, waitFor, type TestServer } from '../helpers.ts'
import type { PreviewState, Review, ReviewComment, RunEvent, Task, TaskChange, TaskDetail, TaskMessage } from '../../shared/types.ts'

const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))

const PREVIEW_SERVER = `require('http').createServer((q, r) => r.end('preview of ' + require('fs').readFileSync('VERSION', 'utf8').trim())).listen(process.env.PORT)`

function yaml(extra = '') {
  return `version: 1
agents: { default: claude, spec: claude, implement: claude, review: claude }
limits: { max_parallel_runs: 2, reserve_for_review: 85%, max_retries: 2 }
importance:
  - path: "src/billing/**/*.test.*"
    class: boring
  - path: "src/billing/**"
    class: important
  - default: boring
gates: { spec_approval: true, code_review: important_only, merge: human }
verify:
  commands: ["test -f src/billing/feature.ts"]
git: { host: none, branch_prefix: tigermilk/ }
${extra}`
}

async function setup(extra = '') {
  const repo = makeRepo({ 'tigermilk.yaml': yaml(extra), 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n', 'VERSION': 'main\n' })
  const s = await startServer()
  servers.push(s)
  const r = await s.api('POST', '/api/repos', { path: repo })
  return { s, repo, repoId: r.id as number }
}

const task = (s: TestServer, id: number) => s.api<TaskDetail>('GET', `/api/tasks/${id}`)
const until = (s: TestServer, id: number, state: string, ms = 20_000) =>
  waitFor(async () => {
    const t = await task(s, id)
    return t.state === state && t
  }, ms, () => `task ${id} never reached ${state}\n${s.output().slice(-2500)}`)

async function reviewReady(s: TestServer, key: string) {
  return waitFor(async () => {
    const x = await s.api<Review>('GET', `/api/reviews/${key}`)
    return x.aiStatus !== 'pending' && x
  })
}

test('a message while the agent builds stops it and resumes the same session with the message', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'implement', nth: 1, sleepMs: 4000 }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  // Running, and its session is known (the CLI reports it first thing).
  await waitFor(async () => (await task(s, t.id)).runs.some((r) => r.stage === 'implement' && r.status === 'running' && r.sessionId))

  const m = await s.api<TaskMessage>('POST', `/api/tasks/${t.id}/messages`, { text: 'Use the helper in lib/time.ts instead' })
  assert.equal(m.effect, 'steer')
  const d = await until(s, t.id, 'awaiting_review')

  const impl = s.calls().filter((c) => c.kind === 'implement')
  assert.equal(impl.length, 2, 'stopped once, then resumed')
  assert.equal(impl[1].resume, impl[0].session, 'the same agent session continues')
  assert.match(impl[1].prompt, /stopped you to send a message/)
  assert.match(impl[1].prompt, /Use the helper in lib\/time\.ts instead/)
  const implRuns = d.runs.filter((r) => r.stage === 'implement')
  assert.equal(implRuns.length, 1, 'one run, resumed, not a new stage')
  assert.deepEqual(d.messages.map((x) => [x.text, x.effect]), [['Use the helper in lib/time.ts instead', 'steer']])

  // What the agent said along the way, for the timeline.
  const notes = await s.api<RunEvent[]>('GET', `/api/tasks/${t.id}/notes`)
  assert.ok(notes.some((n) => n.text === 'Reading the code before changing it.'))
  assert.ok(notes.some((n) => n.text === 'Picking up where I stopped, with your feedback.'))
  assert.ok(notes.every((n) => ['text', 'error', 'locked'].includes(n.kind)))
  const later = await s.api<RunEvent[]>('GET', `/api/tasks/${t.id}/notes?after=${notes.at(-1)!.id}`)
  assert.equal(later.length, 0)

  // The worktree's changed files, classified.
  const changes = await s.api<TaskChange[]>('GET', `/api/tasks/${t.id}/changes`)
  assert.deepEqual(changes.map((c) => [c.path, c.class, c.status]), [
    ['src/billing/feature.test.ts', 'boring', 'added'],
    ['src/billing/feature.ts', 'important', 'added'],
  ])
})

test('messages do what the task needs: new spec, answer, code changes, retry; refused when merged', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'implement', nth: 1, action: 'question' }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')

  // Spec gate: a message asks for a new spec.
  const m1 = await s.api<TaskMessage>('POST', `/api/tasks/${t.id}/messages`, { text: 'Also handle refunds' })
  assert.equal(m1.effect, 'spec_changes')
  let d = await until(s, t.id, 'awaiting_spec_approval')
  assert.match(s.calls().filter((c) => c.kind === 'spec')[1].prompt, /Also handle refunds/)
  assert.equal(d.approvals[0].messageId, m1.id, 'the approval points at the message')

  // Question: a message answers it.
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  await until(s, t.id, 'blocked')
  const m2 = await s.api<TaskMessage>('POST', `/api/tasks/${t.id}/messages`, { text: 'No, only charges.' })
  assert.equal(m2.effect, 'answer')
  d = await until(s, t.id, 'awaiting_review')
  assert.match(s.calls().filter((c) => c.kind === 'implement')[1].prompt, /No, only charges\./)

  // Review: fixes collect as comments; Approve is refused while they are open.
  const key = d.reviewKey!
  const r = await reviewReady(s, key)
  for (const f of r.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${key}/files`, { path: f.path, reviewed: true })
  const c1 = await s.api<ReviewComment>('POST', `/api/reviews/${key}/comments`, { file: 'src/billing/feature.ts', line: 2, text: 'Return early for n = 0', source: 'line' })
  await s.api<ReviewComment>('POST', `/api/reviews/${key}/comments`, { file: 'src/billing/feature.ts', symbol: 'helper', text: 'Rename to double', source: 'symbol' })
  assert.equal((await s.raw('POST', `/api/reviews/${key}/comments`, { file: 'nope.ts', line: 1, text: 'x', source: 'line' })).status, 400)
  assert.equal((await s.raw('POST', `/api/reviews/${key}/comments`, { file: 'src/billing/feature.ts', text: 'x', source: 'line' })).status, 400, 'a line comment needs a line')
  const refused = await s.raw('POST', `/api/reviews/${key}/decision`, { decision: 'approved' })
  assert.equal(refused.status, 409)
  assert.match(refused.body.error, /2 open change requests/)
  await s.api('DELETE', `/api/reviews/${key}/comments/${c1.id}`)
  assert.equal((await s.api<ReviewComment[]>('GET', `/api/reviews/${key}/comments`)).length, 1)

  // A message on the review sends the code back with the open fixes.
  const m3 = await s.api<TaskMessage>('POST', `/api/tasks/${t.id}/messages`, { text: 'Also log the result' })
  assert.equal(m3.effect, 'code_changes')
  const comments = await s.api<ReviewComment[]>('GET', `/api/reviews/${key}/comments`)
  assert.deepEqual(comments.map((c) => c.status), ['sent'])
  assert.equal((await s.raw('DELETE', `/api/reviews/${key}/comments/${comments[0].id}`)).status, 409, 'a sent fix stays')
  d = await until(s, t.id, 'awaiting_review')
  const impl = s.calls().filter((c) => c.kind === 'implement')
  assert.equal(impl.length, 3)
  assert.match(impl[2].prompt, /Also log the result/)
  assert.match(impl[2].prompt, /src\/billing\/feature\.ts \(helper\): Rename to double/)
  assert.equal(impl[2].resume, impl[1].session, 'continues the agent\'s own session')
  assert.match(impl[2].prompt, /wants changes/)

  // Request changes from the review page also carries the fixes.
  const key2 = d.reviewKey!
  await reviewReady(s, key2)
  await s.api('POST', `/api/reviews/${key2}/comments`, { file: 'src/billing/feature.ts', line: 1, text: 'Add a doc comment', source: 'line' })
  await s.api('POST', `/api/reviews/${key2}/decision`, { decision: 'changes_requested' })
  d = await until(s, t.id, 'awaiting_review')
  assert.match(s.calls().filter((c) => c.kind === 'implement')[3].prompt, /feature\.ts:1: Add a doc comment/)
  assert.deepEqual(d.messages.map((x) => x.effect), ['spec_changes', 'answer', 'code_changes'])

  // Merged: messages are refused (start a follow-up instead).
  const r3 = await reviewReady(s, d.reviewKey!)
  for (const f of r3.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${d.reviewKey}/files`, { path: f.path, reviewed: true })
  await s.api('POST', `/api/reviews/${d.reviewKey}/decision`, { decision: 'approved' })
  await until(s, t.id, 'ready_to_merge')
  await s.api('POST', `/api/tasks/${t.id}/merge`, { force: true })
  const done = await s.raw('POST', `/api/tasks/${t.id}/messages`, { text: 'one more thing' })
  assert.equal(done.status, 409)
  assert.match(done.body.error, /follow-up/)
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/messages`, { text: '  ' })).status, 400)
})

test('a message on a failed task retries it with the message', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'implement', action: 'error' }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  await until(s, t.id, 'failed')
  s.script([])
  const m = await s.api<TaskMessage>('POST', `/api/tasks/${t.id}/messages`, { text: 'Try again, the network is back' })
  assert.equal(m.effect, 'retry')
  await until(s, t.id, 'awaiting_review')
  assert.match(s.calls().filter((c) => c.kind === 'implement').at(-1).prompt, /the network is back/)
})

test('spec edits: the human version is built; classes carry into the review; locked paths are reverted', async () => {
  const { s, repoId } = await setup()
  // The first build ignores the lock (as a careless agent would); the second keeps away.
  s.script([{ kind: 'implement', nth: 1, writeFiles: { 'src/billing/feature.ts': 'export function feature() {\n  return 1\n}\n', 'src/billing/charge.ts': 'export function charge() {\n  return 2\n}\n' } }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  const first = await until(s, t.id, 'awaiting_spec_approval')
  assert.deepEqual(first.originalSpec?.criteria, first.spec?.criteria)

  const edited = {
    goal: 'Add the feature, and nothing else.',
    criteria: ['The feature works as described', 'Use the existing charge helper'],
    touchMap: [
      { path: 'src/billing/feature.ts', why: 'the feature', class: 'important' },
      { path: 'src/billing/feature.test.ts', why: 'tests', class: 'important' },
      { path: 'src/billing/charge.ts', why: 'locked by you', class: 'important', locked: true },
    ],
  }
  const bad = await s.raw('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved', spec: { ...edited, touchMap: [{ path: '../etc/passwd', why: '' }] } })
  assert.equal(bad.status, 400)
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved', spec: { ...edited, goal: ' ' } })).status, 400)
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved', spec: edited })

  const d = await until(s, t.id, 'awaiting_review')
  assert.equal(d.spec?.goal, 'Add the feature, and nothing else.')
  assert.deepEqual(d.spec?.touchMap.map((x) => [x.path, x.class, x.classSource, !!x.locked]), [
    ['src/billing/feature.ts', 'important', 'rule', false],
    ['src/billing/feature.test.ts', 'important', 'human', false],
    ['src/billing/charge.ts', 'important', 'rule', true],
  ])
  assert.equal(d.originalSpec?.goal, 'Add the feature described in the task.', 'the agent\'s version is kept to show the edits')

  const impl = s.calls().filter((c) => c.kind === 'implement')
  assert.match(impl[0].prompt, /Use the existing charge helper/)
  assert.match(impl[0].prompt, /Locked by the human, do not change \(files or globs\): src\/billing\/charge\.ts/)
  assert.equal(impl.length, 2, 'the lock broke once, so the agent went again')
  assert.match(impl[1].prompt, /You changed paths the human locked.*src\/billing\/charge\.ts/)
  assert.equal(impl[1].resume, impl[0].session)
  const locked = (await s.api<RunEvent[]>('GET', `/api/tasks/${t.id}/notes`)).filter((n) => n.kind === 'locked')
  assert.deepEqual(locked.map((n) => n.text), ['src/billing/charge.ts'])
  assert.equal(readFileSync(join(d.worktree!, 'src/billing/charge.ts'), 'utf8'), 'export function charge() {\n  return 1\n}\n', 'reverted')

  const r = await reviewReady(s, d.reviewKey!)
  assert.ok(!r.files.some((f) => f.path === 'src/billing/charge.ts'), 'the locked file is not part of the change')
  const testFile = r.files.find((f) => f.path === 'src/billing/feature.test.ts')!
  assert.equal(testFile.class, 'important')
  assert.equal(testFile.classSource, 'human', 'the class picked on the spec wins in the review')
})

test('unlocking a path tells the agent; a new spec draft keeps the human locks', async () => {
  const { s, repoId } = await setup()
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  const d = await until(s, t.id, 'awaiting_spec_approval')
  const touchMap = [...d.spec!.touchMap, { path: 'src/db/**', why: '', class: 'important', locked: true }]
  // Changes requested with an edited spec: the next draft keeps the lock.
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'changes_requested', comment: 'shorter', spec: { ...d.spec, touchMap } })
  const d2 = await until(s, t.id, 'awaiting_spec_approval')
  assert.ok(d2.spec!.touchMap.some((x) => x.path === 'src/db/**' && x.locked))
  assert.match(s.calls().filter((c) => c.kind === 'spec')[1].prompt, /shorter/)

  s.script([{ kind: 'implement', nth: 1, action: 'question' }])
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  await until(s, t.id, 'blocked')
  const after = await s.api<TaskDetail>('POST', `/api/tasks/${t.id}/unlock`, { path: 'src/db/**' })
  assert.ok(!after.spec!.touchMap.find((x) => x.path === 'src/db/**')!.locked)
  assert.equal(after.messages.at(-1)!.effect, 'answer')
  assert.match(after.messages.at(-1)!.text, /You may change src\/db\/\*\* now/)
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/unlock`, { path: 'src/db/**' })).status, 404)
})

test('follow-up: a merged task starts a new one with its context and picked review notes', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'review', output: { pass: true, summary: 'Fine.', issues: [
    { file: 'src/billing/feature.ts', line: 2, severity: 'minor', text: 'Name the magic number' },
    { file: 'README.md', severity: 'minor', text: 'Mention the feature' },
  ] } }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  const d = await until(s, t.id, 'awaiting_review')
  const r = await reviewReady(s, d.reviewKey!)
  for (const f of r.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${d.reviewKey}/files`, { path: f.path, reviewed: true })
  await s.api('POST', `/api/reviews/${d.reviewKey}/decision`, { decision: 'approved' })
  await until(s, t.id, 'ready_to_merge')
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/follow-up`, { text: 'x' })).status, 409, 'only merged tasks')
  await s.api('POST', `/api/tasks/${t.id}/merge`, { force: true })

  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/follow-up`, {})).status, 400)
  const f = await s.api<Task>('POST', `/api/tasks/${t.id}/follow-up`, { text: 'Also add a FAQ', picks: [1], start: false })
  assert.equal(f.parentId, t.id)
  assert.equal(f.title, 'Also add a FAQ')
  assert.equal(f.state, 'backlog')
  assert.match(f.body, /README\.md: Mention the feature/)
  assert.doesNotMatch(f.body, /magic number/)
  assert.match(f.body, /Follow-up to #\d+ "Add feature"/)
  const f2 = await s.api<Task>('POST', `/api/tasks/${t.id}/follow-up`, { picks: [0] })
  assert.equal(f2.title, 'Name the magic number')
  assert.notEqual(f2.state, 'backlog', 'started by default')
  assert.deepEqual((await task(s, t.id)).children.map((c) => c.id), [f.id, f2.id])
})

test('preview: runs the app from the task worktree and from base, on free ports, and stops', async () => {
  const { s, repoId } = await setup(`preview:\n  command: node -e "${PREVIEW_SERVER.replace(/"/g, '\\"')}"\n  path: /checkout\n`)
  s.script([{ kind: 'implement', writeFiles: { 'src/billing/feature.ts': 'export const feature = 1\n', 'VERSION': 'task\n' } }])
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  assert.equal((await task(s, t.id)).previewable, true)
  assert.equal((await s.raw('POST', `/api/tasks/${t.id}/preview`, { target: 'task' })).status, 409, 'no worktree yet')
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  await until(s, t.id, 'awaiting_review')

  await s.api('POST', `/api/tasks/${t.id}/preview`, { target: 'task' })
  await s.api('POST', `/api/tasks/${t.id}/preview`, { target: 'base' })
  const running = await waitFor(async () => {
    const l = await s.api<PreviewState[]>('GET', `/api/tasks/${t.id}/preview`)
    return l.every((p) => p.status === 'running') && l
  }, 20_000, () => s.output().slice(-2000))
  assert.equal(running[0].path, '/checkout')
  assert.equal(await (await fetch(`http://127.0.0.1:${running[0].port}/checkout`)).text(), 'preview of task')
  assert.equal(await (await fetch(`http://127.0.0.1:${running[1].port}/`)).text(), 'preview of main')
  assert.ok(running[1].sha && existsSync(join(s.dataDir, 'worktrees', `preview-base-${t.id}`)))

  const stopped = await s.api<PreviewState[]>('DELETE', `/api/tasks/${t.id}/preview`)
  assert.deepEqual(stopped.map((p) => p.status), ['stopped', 'stopped'])
  await waitFor(async () => !(await fetch(`http://127.0.0.1:${running[0].port}/`).then(() => true, () => false)))
  assert.ok(!existsSync(join(s.dataDir, 'worktrees', `preview-base-${t.id}`)), 'base checkout removed')
})

test('preview: a repo without a command says so; a command that never listens fails with its output', async () => {
  const { s, repoId } = await setup()
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  await until(s, t.id, 'awaiting_review')
  assert.equal((await task(s, t.id)).previewable, false)
  const r = await s.raw('POST', `/api/tasks/${t.id}/preview`, { target: 'task' })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /preview\.command/)
})

test('preview: a command that exits is reported as failed with its output', async () => {
  const { s, repoId } = await setup(`preview:\n  command: echo starting up && exit 3\n`)
  const t = await s.api<Task>('POST', '/api/tasks', { repoId, title: 'Add feature', start: true })
  await until(s, t.id, 'awaiting_spec_approval')
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  await until(s, t.id, 'awaiting_review')
  await s.api('POST', `/api/tasks/${t.id}/preview`, { target: 'task' })
  const failed = await waitFor(async () => {
    const p = (await s.api<PreviewState[]>('GET', `/api/tasks/${t.id}/preview`))[0]
    return p.status === 'failed' && p
  })
  assert.match(failed.error!, /exited \(3\)/)
  assert.match(failed.output, /starting up/)
})
