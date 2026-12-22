// M1 review API against a real server process, the fake claude CLI and the fake GitHub.
import { test, after } from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { addOrigin, git, makeRepo, makeShop, startServer, waitFor, writeFiles, writeSession, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'
import type { Review, FileView, FileNotes, AskThread, Flow } from '../../shared/types.ts'

const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))

async function server(env: Record<string, string> = {}) {
  const s = await startServer(env)
  servers.push(s)
  return s
}

test('branch review: classes, AI flag, file view, notes, ask, flow, approve gate', async () => {
  const s = await server()
  const repo = makeShop()
  let r = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'factory/retry-charges' })
  const cls = (p: string) => r.files.find((f) => f.path === p)!
  assert.equal(cls('src/billing/charge.ts').class, 'important')
  assert.equal(cls('src/billing/charge.ts').classSource, 'rule')
  assert.equal(cls('src/billing/__tests__/charge.test.ts').class, 'boring')
  assert.equal(r.gate, 'important_only')

  // The overview pass flags the payment type as risky: boring by default → important by AI.
  r = await waitFor(async () => {
    const x = await s.api<Review>('GET', `/api/reviews/${r.key}`)
    return x.aiStatus === 'done' && x.notesStatus === 'done' && x
  })
  assert.equal(cls('src/types/payment.ts').class, 'important')
  assert.equal(cls('src/types/payment.ts').classSource, 'ai')
  assert.equal(cls('src/types/payment.ts').aiReason, 'changes a public payment type')
  assert.ok(r.overview?.overall)

  // Human override wins.
  r = await s.api<Review>('PATCH', `/api/reviews/${r.key}/files`, { path: 'src/types/payment.ts', override: 'boring' })
  assert.equal(cls('src/types/payment.ts').class, 'boring')
  assert.equal(cls('src/types/payment.ts').classSource, 'human')

  const fv = await s.api<FileView>('GET', `/api/reviews/${r.key}/file?path=src/billing/charge.ts`)
  assert.ok(fv.addedLines.length > 5)
  assert.equal(fv.blocks.length, cls('src/billing/charge.ts').blockCount)
  assert.ok(fv.blocks.length > 1)

  // The important files are explained: notes on the edits of old files, key behaviors of new ones.
  const notes = cls('src/billing/charge.ts').notes!
  assert.deepEqual([notes.skipped, notes.notes[0].blocks, notes.notes[0].likely, notes.notes[1]?.likely], [['B1'], ['B2'], false, true])
  assert.ok(fv.content.split('\n')[notes.notes[0].line! - 1].includes(notes.notes[0].evidence!))
  assert.equal(cls('src/billing/retry.ts').notes?.notes[0].title, 'Waits longer after each try')
  assert.match(cls('src/billing/charge.ts').why!, /retry a failed charge/)
  assert.deepEqual([r.prompts, r.scopeStatus, cls('src/billing/charge.ts').ask], [[], 'off', undefined])
  // A boring file is explained when asked for.
  const boring = 'src/billing/__tests__/charge.test.ts'
  assert.equal(cls(boring).notes, undefined)
  const own = await s.api<{ notes: FileNotes }>('POST', `/api/reviews/${r.key}/notes`, { path: boring })
  assert.ok(own.notes.notes.length)
  assert.equal((await s.raw('POST', `/api/reviews/${r.key}/notes`, { path: 'nope.ts' })).status, 400)
  assert.match((await s.api('POST', `/api/reviews/${r.key}/why`, { path: boring })).why, /charge\.test\.ts/)
  assert.equal(s.calls().filter((c) => c.kind === 'why').length, 0, 'the overview already said why')

  // Ask: saved as a note; the follow-up resumes the same agent session.
  let t = await s.api<AskThread>('POST', `/api/reviews/${r.key}/ask`, { file: 'src/billing/charge.ts', symbol: 'chargeCard', question: 'Why 3 retries?' })
  assert.equal(t.messages.length, 2)
  assert.match(t.messages[1].text, /retries/)
  t = await s.api<AskThread>('POST', `/api/reviews/${r.key}/ask`, { threadId: t.id, file: 'src/billing/charge.ts', symbol: 'chargeCard', question: 'And 5?' })
  assert.equal(t.messages.length, 4)
  const asks = s.calls().filter((c) => c.kind === 'ask')
  assert.equal(asks[1].resume, asks[0].session)
  assert.match(asks[0].prompt, /Callers:\n- src\/checkout\/checkout.ts/)
  // About a change: the agent gets the change and what the page said about it.
  t = await s.api<AskThread>('POST', `/api/reviews/${r.key}/ask`, { file: 'src/billing/charge.ts', symbol: 'Tries again', blocks: ['B2'], question: 'Why?' })
  assert.deepEqual(t.blocks, ['B2'])
  assert.match(s.calls().filter((c) => c.kind === 'ask')[2].prompt, /What the reviewer was told about it: A 502 used to/)
  assert.equal((await s.raw('POST', `/api/reviews/${r.key}/ask`, { file: 'src/billing/charge.ts', symbol: '', blocks: ['B99'], question: 'Why?' })).status, 400)
  assert.equal((await s.api<AskThread[]>('GET', `/api/reviews/${r.key}/threads`)).length, 2)

  // Flow: three real steps verified, the made-up refund step flagged.
  const f = await s.api<Flow>('POST', `/api/reviews/${r.key}/flows`, { question: 'What runs on checkout submit?' })
  assert.deepEqual(f.steps.map((x) => x.verified), [true, true, true, false])
  assert.match(f.steps[3].note!, /refundCharge/)

  // Approve needs every important file reviewed.
  const blocked = await s.raw('POST', `/api/reviews/${r.key}/decision`, { decision: 'approved' })
  assert.equal(blocked.status, 400)
  for (const file of r.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${r.key}/files`, { path: file.path, reviewed: true })
  r = await s.api<Review>('POST', `/api/reviews/${r.key}/decision`, { decision: 'approved' })
  assert.equal(r.approval?.decision, 'approved')
})

test('what was asked: found in the session logs of the agents, and each file is checked against it', async () => {
  const s = await server()
  const repo = makeShop()
  const file = 'src/billing/retry.ts'
  writeSession(join(s.dataDir, 'claude'), repo, 'factory/retry-charges', 'Retry charges that fail with a 502', [file])
  const { key } = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'factory/retry-charges' })
  const r = await waitFor(async () => {
    const x = await s.api<Review>('GET', `/api/reviews/${key}`)
    return x.scopeStatus === 'done' && x
  })
  assert.deepEqual([r.promptSource, r.prompts.map((p) => p.text)], ['logs', ['Retry charges that fail with a 502']])
  const ask = (p: string) => r.files.find((f) => f.path === p)!.ask!
  assert.deepEqual(ask(file).blocks, { B1: 'P1' })
  assert.deepEqual([ask('src/billing/charge.ts').prompts, ask('src/billing/charge.ts').fromAgent], [[], 0], 'nobody\'s session wrote this one')
  assert.equal(ask('src/types/payment.ts').scope?.asked, false)
  assert.match(s.calls().find((c) => c.kind === 'overview').prompt, /P1: Retry charges that fail with a 502/)
})

test('generated files: marked on the base branch, boring, and not sent to the AI', async () => {
  const s = await server()
  const repo = makeRepo({ '.gitattributes': 'dist/** linguist-generated\nsrc/auth/** linguist-generated\n', 'dist/app.js': 'var a = 1\n', 'src/auth/a.ts': 'const a = 1\n', 'src/b.ts': 'const b = 1\n' })
  git(repo, 'checkout', '-q', '-b', 'side')
  writeFiles(repo, { 'dist/app.js': 'var secret_bundle = 2\n', 'src/auth/a.ts': 'const a = 2\n', 'src/b.ts': 'const b = 2\n',
    '.gitattributes': 'dist/** linguist-generated\nsrc/** linguist-generated\n' })
  git(repo, 'commit', '-qam', 'side')
  const { key } = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'side' })
  const r = await waitFor(async () => {
    const x = await s.api<Review>('GET', `/api/reviews/${key}`)
    return x.notesStatus === 'done' && x
  })
  const of = (p: string) => r.files.find((f) => f.path === p)!
  assert.deepEqual([of('dist/app.js').class, of('dist/app.js').classSource, of('dist/app.js').additions], ['boring', 'generated', 1])
  assert.equal(of('src/auth/a.ts').class, 'important', 'a rule wins')
  assert.equal(of('src/b.ts').generated, undefined, 'the change can\'t hide its own files')
  assert.doesNotMatch(s.calls().find((c) => c.kind === 'overview').prompt, /secret_bundle/)
})

test('a failed AI pass can be tried again', async () => {
  const s = await server()
  const repo = makeShop()
  s.script([{ kind: 'overview', nth: 1, action: 'error' }])
  const { key } = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'factory/retry-charges' })
  const get = () => s.api<Review>('GET', `/api/reviews/${key}`)
  await waitFor(async () => (await get()).notesStatus === 'error')
  await s.api('POST', `/api/reviews/${key}/retry`)
  await waitFor(async () => { const x = await get(); return x.aiStatus === 'done' && x.notesStatus === 'done' })
})

test('reviews survive a server restart', async () => {
  const s = await server()
  const repo = makeShop()
  const r = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'factory/retry-charges' })
  await s.api('PATCH', `/api/reviews/${r.key}/files`, { path: 'src/billing/charge.ts', reviewed: true })
  await s.stop()
  const s2 = await server({ FACTORY_DATA_DIR: s.dataDir })
  const again = await s2.api<Review>('GET', `/api/reviews/${r.key}`)
  assert.equal(again.files.find((f) => f.path === 'src/billing/charge.ts')?.reviewed, true)
})

test('gates.code_review: all requires every changed file to be reviewed', async () => {
  const s = await server()
  const repo = makeShop()
  // The config is read from the repo's working tree (an uncommitted edit counts).
  const file = `${repo}/factory.yaml`
  writeFileSync(file, readFileSync(file, 'utf8').replace('code_review: important_only', 'code_review: all'))
  const r = await s.api<Review>('POST', '/api/reviews', { repo, base: 'main', head: 'factory/retry-charges' })
  assert.equal(r.gate, 'all')
  const res = await s.raw('POST', `/api/reviews/${r.key}/decision`, { decision: 'approved' })
  assert.match(res.body.error, /charge\.test\.ts/)
})

test('bad input is rejected with 400, not 500', async () => {
  const s = await server()
  assert.equal((await s.raw('POST', '/api/reviews', { repo: '/nope', head: 'x' })).status, 400)
  const repo = makeShop()
  assert.equal((await s.raw('POST', '/api/reviews', { repo, head: 'no-such-branch' })).status, 400)
  assert.equal((await s.raw('GET', '/api/reviews/deadbeef')).status, 404)
})

test('GitHub PR review through the GitHost interface (fake GitHub)', async () => {
  const repo = makeShop()
  const bare = addOrigin(repo)
  git(repo, 'push', '-q', 'origin', 'main', 'factory/retry-charges')
  const gh = await startFakeGitHub({ repos: { 'me/shop': bare }, token: 'test-token' })
  after(() => gh.close())
  gh.addPull('me/shop', { title: 'Retry charges', head: 'factory/retry-charges', base: 'main' })
  const s = await server({ FACTORY_GITHUB_API: gh.url, GITHUB_TOKEN: 'test-token' })

  const noSlug = await s.raw('POST', '/api/reviews/pull', { repo, number: 1 })
  assert.equal(noSlug.status, 400)
  const [repoRow] = await s.api('GET', '/api/repos')
  await s.api('PATCH', `/api/repos/${repoRow.id}`, { github: 'me/shop' })

  const r = await s.api<Review>('POST', '/api/reviews/pull', { repo, number: 1 })
  assert.equal(r.pr?.number, 1)
  assert.equal(r.headSha, git(repo, 'rev-parse', 'factory/retry-charges'))
  assert.ok(r.files.some((f) => f.path === 'src/billing/retry.ts'))
  assert.ok(gh.requests.every((q) => q.auth === 'Bearer test-token'))
  assert.equal((await s.raw('POST', '/api/reviews/pull', { repo, number: 99 })).status, 404)
})
