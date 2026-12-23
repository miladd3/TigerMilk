// `npm run demo` shows a finished review on a machine without any agent.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { ROOT, tmp, waitFor } from '../helpers.ts'
import type { AskThread, FileNotes, Review } from '../../shared/types.ts'

const port = await new Promise<number>((r) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number }
    s.close(() => r(port))
  })
})
const state = tmp('tigermilk-demo-')
let out = ''
const demo = spawn(process.execPath, [join(ROOT, 'scripts/demo.ts')], {
  // A password and a token of the real one must not get in the way.
  env: { ...process.env, PORT: String(port), TIGERMILK_DEMO_DIR: state, TIGERMILK_PASSWORD: 'secret', GITHUB_TOKEN: 'x' },
})
demo.stdout.on('data', (c) => (out += c))
demo.stderr.on('data', (c) => (out += c))
after(() => demo.kill())

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${port}/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) } as RequestInit)
  assert.ok(res.ok, `${path}: ${res.status}`)
  return res.json() as Promise<T>
}

let review: Review
test('every file is explained, with proof from the code', async () => {
  const link = await waitFor(() => /http:\S+\/review\?\S+/.exec(out)?.[0], 20_000, () => out)
  const ref = Object.fromEntries(new URL(link).searchParams)
  review = await waitFor(async () => {
    const r = await api<Review>('POST', '/reviews', ref)
    assert.equal(r.aiError, undefined)
    return r.scopeStatus === 'done' && r
  }, 20_000, () => out)
  assert.equal(review.files.length, 7)
  assert.deepEqual(review.prompts.map((p) => p.text), ['Retry a charge when the payment provider is down'])
  assert.deepEqual(review.files.filter((f) => f.ask?.scope?.asked === false).map((f) => f.path), ['src/auth/session.ts', 'src/types/payment.ts'])
  for (const f of review.files) {
    assert.ok(f.why && f.summary && f.ask?.prompts.length, f.path)
    // Those of the boring files come when asked for, as on the page.
    const { notes, skipped } = f.notes ?? (await api<{ notes: FileNotes }>('POST', `/reviews/${review.key}/notes`, { path: f.path })).notes
    assert.ok(notes.length, f.path)
    for (const n of notes) assert.ok(!n.likely && n.evidence, `${f.path}: ${n.title}`)
    if (f.status === 'modified') assert.equal(notes.flatMap((n) => n.blocks).length + skipped.length, f.blockCount, f.path)
  }
})

test('it answers questions, and says that no AI did', async () => {
  const ask = (question: string, threadId?: number) =>
    api<AskThread>('POST', `/reviews/${review.key}/ask`, { file: 'src/billing/charge.ts', symbol: '', question, threadId })
  const t = await ask('Can this charge a customer twice?')
  assert.match(t.messages.at(-1)!.text, /another card[\s\S]*written in advance/)
  const more = await ask('And why did the login change?', t.id)
  assert.match(more.messages.at(-1)!.text, /not needed for this change/)
  // The page suggests this one, and it says nothing about which file it means.
  assert.match((await ask('What could break?', t.id)).messages.at(-1)!.text, /payment ID on line 9/)
  assert.match((await ask('Tell me a joke')).messages.at(-1)!.text, /only answer a few questions/)
})
