// The spec's page and drafts: HTML or Markdown from factory.yaml, a new draft keeps the old one, going back,
// what the agents get. Real server, fake CLIs, throwaway repos.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeRepo, startServer, waitFor, type TestServer } from '../helpers.ts'
import type { Task, TaskDetail } from '../../shared/types.ts'

const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))

const yaml = (extra = '') => `version: 1
importance:
  - path: "src/billing/**/*.test.*"
    class: boring
  - path: "src/billing/**"
    class: important
  - default: boring
git: { host: none, branch_prefix: factory/ }
${extra}`

async function setup(extra = '') {
  const repo = makeRepo({ 'factory.yaml': yaml(extra), 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n' })
  const s = await startServer()
  servers.push(s)
  const r = await s.api('POST', '/api/repos', { path: repo })
  return { s, repoId: r.id as number }
}
const task = (s: TestServer, id: number) => s.api<TaskDetail>('GET', `/api/tasks/${id}`)
const atGate = (s: TestServer, id: number, drafts: number) => waitFor(async () => {
  const t = await task(s, id)
  return t.state === 'awaiting_spec_approval' && t.specDrafts.length === drafts && t
}, 20_000, () => `task ${id} has no draft ${drafts}\n${s.output().slice(-2000)}`)
const newTask = (s: TestServer, repoId: number) => s.api<Task>('POST', '/api/tasks', { repoId, title: 'Retry charges', start: true })

test('a new draft starts from the current one, keeps locks, and the old draft can come back', async () => {
  const { s, repoId } = await setup()
  const { id } = await newTask(s, repoId)
  const first = await atGate(s, id, 1)
  assert.deepEqual(first.specPage, { n: 1, format: 'html', stale: false })

  const { goal, touchMap } = first.spec!
  const edited = { goal, criteria: ['Only my criterion'], touchMap: touchMap.map((t) => (t.path.includes('.test.') ? { ...t, locked: true } : t)) }
  await s.api('POST', `/api/tasks/${id}/messages`, { text: 'Show what happens when all three fail', spec: edited })
  const second = await atGate(s, id, 2)
  assert.equal(second.specPage!.n, 2)
  assert.equal(second.specDrafts[0].prompt, undefined)
  assert.equal(second.specDrafts[1].prompt, 'Show what happens when all three fail')
  assert.equal(second.spec!.touchMap.find((t) => t.path.includes('.test.'))!.locked, true)

  const again = s.calls().filter((c) => c.kind === 'spec')[1].prompt
  assert.match(again, /Current draft:[\s\S]*Only my criterion[\s\S]*<page>[\s\S]*tries again by itself[\s\S]*<\/page>/)
  assert.match(again, /Show what happens when all three fail/)

  // Draft 1 comes back with the edits made on it; its page no longer matches the checklist.
  const back = await s.api<TaskDetail>('POST', `/api/tasks/${id}/spec/draft`, { n: 1 })
  assert.deepEqual(back.spec!.criteria, ['Only my criterion'])
  assert.deepEqual(back.specPage, { n: 1, format: 'html', stale: true })
  assert.equal(back.specDrafts.length, 2)
  assert.equal((await s.raw('POST', `/api/tasks/${id}/spec/draft`, { n: 9 })).status, 404)

  // The builder gets the contract and the page.
  await s.api('POST', `/api/tasks/${id}/spec`, { decision: 'approved' })
  const impl = await waitFor(() => s.calls().find((c) => c.kind === 'implement'))
  assert.match(impl.prompt, /Only my criterion/)
  assert.match(impl.prompt, /the spec wins:\n<page>\n<h1>A failed charge/)
  assert.equal((await s.raw('POST', `/api/tasks/${id}/spec/draft`, { n: 2 })).status, 409)
  await waitFor(async () => (await task(s, id)).state === 'awaiting_review', 20_000)
  await s.api('DELETE', `/api/tasks/${id}`)
})

test('spec.format: md gives a Markdown page', async () => {
  const { s, repoId } = await setup('spec: { format: md }')
  const { id } = await newTask(s, repoId)
  const t = await atGate(s, id, 1)
  assert.equal(t.specPage!.format, 'md')
  assert.match(t.specPage!.text!, /in \*\*Markdown\*\*/)
})

test('a spec without a usable page still reaches the gate', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'spec', output: { goal: 'g', criteria: ['c'], touchMap: [{ path: 'a.ts', why: 'w' }] } }])
  const { id } = await newTask(s, repoId)
  const t = await atGate(s, id, 1)
  assert.equal(t.specPage, undefined)
  assert.equal(t.spec!.goal, 'g')
})
