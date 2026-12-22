// Opt-in smoke test with the REAL claude CLI (spends a little of your plan; uses haiku unless
// FACTORY_MODEL_SMART is set). Runs one small task end to end on a throwaway repo in /tmp:
// spec → approve → implement in a worktree → verify (node --test) → review (notes, Ask, flow) → local merge.
// Usage: node scripts/smoke-real-claude.ts
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git, makeRepo, startServer, waitFor } from '../test/helpers.ts'
import type { Flow, FileNotes, Review, TaskDetail } from '../shared/types.ts'

const repo = makeRepo({
  'factory.yaml': `version: 1
agents: { default: claude, spec: claude, implement: claude, review: claude }
limits: { max_parallel_runs: 1, reserve_for_review: 85%, on_limit: wait, api_key_monthly_cap: 0, max_retries: 1 }
importance:
  - path: "src/**"
    class: important
  - default: boring
  - ai_flags: true
gates: { spec_approval: true, code_review: important_only, merge: human }
verify:
  commands: ["node --test"]
git: { host: none, branch_prefix: factory/ }
`,
  'src/math.js': 'export function add(a, b) {\n  return a + b\n}\n',
  'src/math.test.js': "import { test } from 'node:test'\nimport assert from 'node:assert'\nimport { add } from './math.js'\n\ntest('add', () => assert.equal(add(1, 2), 3))\n",
  'package.json': '{ "type": "module" }\n',
})
console.log(`throwaway repo: ${repo}`)

const s = await startServer({
  FACTORY_CLAUDE_BIN: 'claude',
  FACTORY_CODEX_BIN: 'codex-not-installed',
  FACTORY_MODEL_SMART: process.env.FACTORY_MODEL_SMART ?? 'haiku',
  FACTORY_MODEL_FAST: 'haiku',
  FACTORY_RETRY_BASE_MS: '5000',
})
const step = (m: string) => console.log(`[${new Date().toLocaleTimeString()}] ${m}`)
const task = (id: number) => s.api<TaskDetail>('GET', `/api/tasks/${id}`)
const until = (id: number, states: string[], ms = 15 * 60_000) =>
  waitFor(async () => {
    const t = await task(id)
    if (t.state === 'failed') throw Object.assign(new Error(`task failed: ${t.error}`), { fatal: true })
    return states.includes(t.state) && t
  }, ms, () => `timed out waiting for ${states.join('/')}\n${s.output().slice(-3000)}`).catch(async (e) => {
    console.error(e.message, '\n', (await task(id)).error ?? '')
    await s.stop()
    process.exit(1)
  })

try {
  const { id: repoId } = await s.api('POST', '/api/repos', { path: repo })
  const t = await s.api('POST', '/api/tasks', { repoId, title: 'Add a subtract function', body: 'Add subtract(a, b) to src/math.js with a test.', start: true })
  step('spec running')
  let d = await until(t.id, ['awaiting_spec_approval'])
  step(`spec: ${d.spec?.goal}\n  touch map: ${d.spec?.touchMap.map((x) => `${x.path} (${x.class})`).join(', ')}`)
  await s.api('POST', `/api/tasks/${t.id}/spec`, { decision: 'approved' })
  step('implementing')
  d = await until(t.id, ['awaiting_review', 'blocked'])
  if (d.state === 'blocked') throw new Error(`agent asked: ${d.question}`)
  step(`verify: ${d.verify?.commands.map((c) => `${c.command} ${c.ok ? 'ok' : 'FAILED'}`).join(', ')}; AI review: ${d.verify?.ai?.pass ? 'pass' : 'fail'} — ${d.verify?.ai?.summary}`)
  const code = readFileSync(join(d.worktree!, 'src/math.js'), 'utf8')
  if (!/subtract/.test(code)) throw new Error('subtract not in src/math.js')

  const r = await s.api<Review>('GET', `/api/reviews/${d.reviewKey}`)
  step(`review: ${r.files.map((f) => `${f.path} [${f.class}]`).join(', ')}`)
  const e = await s.api<{ notes: FileNotes }>('POST', `/api/reviews/${r.key}/notes`, { path: 'src/math.js' })
  step(`why src/math.js changed: ${e.notes.notes.map((n) => `${n.title}${n.likely ? ' (likely)' : ''}`).join('; ')}`)
  const a = await s.api('POST', `/api/reviews/${r.key}/ask`, { file: 'src/math.js', symbol: 'subtract', question: 'What happens with strings?' })
  step(`ask: ${a.messages[1].text.slice(0, 200).replace(/\n/g, ' ')}`)
  const f = await s.api<Flow>('POST', `/api/reviews/${r.key}/flows`, { question: 'What runs when the test file runs?' })
  step(`flow: ${f.steps.map((x) => `${x.symbol}${x.verified ? ' ✓' : ' ⚠'}`).join(' → ')}`)

  for (const file of r.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${r.key}/files`, { path: file.path, reviewed: true })
  await s.api('POST', `/api/reviews/${r.key}/decision`, { decision: 'approved' })
  d = await until(t.id, ['ready_to_merge'])
  await s.api('POST', `/api/tasks/${t.id}/merge`)
  d = await task(t.id)
  step(`merged: state ${d.state}; main has subtract: ${/subtract/.test(readFileSync(join(repo, 'src/math.js'), 'utf8'))}; worktree removed: ${!existsSync(join(s.dataDir, 'worktrees', `task-${t.id}`))}`)
  step(`main log: ${git(repo, 'log', '--oneline', '-3').replace(/\n/g, ' | ')}`)
  const usage = await s.api('GET', '/api/usage')
  step(`usage: ${JSON.stringify(usage.providers.find((p: any) => p.provider === 'claude'))}`)
  step(`runs: ${d.runs.map((x) => `${x.stage}:${x.status}:${x.tokens}tok`).join(', ')}`)
  console.log('SMOKE OK')
} catch (e) {
  console.error('SMOKE FAILED:', (e as Error).message)
  console.error(s.output().slice(-3000))
  process.exitCode = 1
} finally {
  await s.stop()
}
