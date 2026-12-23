// Opt-in smoke test against REAL GitHub and the REAL claude CLI (haiku). Needs `gh` logged in with the
// `repo` scope. Creates one PRIVATE throwaway repository on your account (never deleted by this script),
// then checks:
//   1. M1: a PR opened by someone else (here: gh) reviewed through Tigermilk (fetch refs/pull/N/head, AI passes)
//   2. M3: a task runs to a PR that Tigermilk opens on GitHub, then Tigermilk merges it
//   3. a Tigermilk PR merged on GitHub directly is noticed (poller) and the task becomes done
//   4. a Tigermilk PR closed on GitHub without merging fails its task
// The GitHub token is taken from `gh auth token` into the server's environment only; it is never printed.
// Usage: node scripts/smoke-real-github.ts            (delete the repo afterwards: gh repo delete <name>)
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git, startServer, tmp, waitFor, writeFiles } from '../test/helpers.ts'
import type { Review, TaskDetail } from '../shared/types.ts'

const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8' }).trim()
const step = (m: string) => console.log(`[${new Date().toLocaleTimeString()}] ${m}`)

const owner = gh('api', 'user', '--jq', '.login')
const name = `tigermilk-sandbox-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`
const slug = `${owner}/${name}`
const dir = join(tmp('tigermilk-gh-'), name)

// ---- the throwaway repo
step(`creating private repo ${slug}`)
gh('repo', 'create', slug, '--private', '--description', 'Throwaway repo for Tigermilk smoke tests. Safe to delete.')
execFileSync('git', ['init', '-q', '-b', 'main', dir])
writeFiles(dir, {
  'package.json': '{ "type": "module" }\n',
  'src/math.js': 'export function add(a, b) {\n  return a + b\n}\n',
  'src/math.test.js': "import { test } from 'node:test'\nimport assert from 'node:assert'\nimport { add } from './math.js'\n\ntest('add', () => assert.equal(add(1, 2), 3))\n",
  'tigermilk.yaml': `version: 1
agents: { default: claude, spec: claude, implement: claude, review: claude }
limits: { max_parallel_runs: 2, reserve_for_review: 85%, max_retries: 1 }
importance:
  - path: "src/**/*.test.js"
    class: boring
  - path: "src/**"
    class: important
  - default: boring
  - ai_flags: true
gates: { spec_approval: false, code_review: important_only, merge: human }
verify:
  commands: ["node --test"]
git: { host: github, branch_prefix: tigermilk/ }
`,
})
git(dir, 'add', '-A')
git(dir, 'commit', '-q', '-m', 'init')
git(dir, 'remote', 'add', 'origin', `https://github.com/${slug}.git`)
// The initial push uses your git credentials (gh); Tigermilk's own pushes use only the token it is given.
execFileSync('git', ['-C', dir, '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '-q', '-u', 'origin', 'main'])

// A PR "from someone else" for the M1 check.
git(dir, 'checkout', '-q', '-b', 'feature/multiply')
writeFiles(dir, { 'src/math.js': 'export function add(a, b) {\n  return a + b\n}\n\nexport function multiply(a, b) {\n  return a * b\n}\n' })
git(dir, 'commit', '-qam', 'Add multiply')
execFileSync('git', ['-C', dir, '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'push', '-q', '-u', 'origin', 'feature/multiply'])
const outsidePr = Number(gh('pr', 'create', '-R', slug, '--head', 'feature/multiply', '--base', 'main', '--title', 'Add multiply', '--body', 'Adds multiply(a, b) next to add.').split('/').pop())
git(dir, 'checkout', '-q', 'main')
step(`outside PR #${outsidePr} opened with gh`)

const s = await startServer({
  TIGERMILK_CLAUDE_BIN: 'claude',
  TIGERMILK_CODEX_BIN: 'codex-not-installed',
  TIGERMILK_MODEL_SMART: process.env.TIGERMILK_MODEL_SMART ?? 'haiku',
  TIGERMILK_MODEL_FAST: 'haiku',
  TIGERMILK_GITHUB_API: 'https://api.github.com',
  GITHUB_TOKEN: gh('auth', 'token'),
  TIGERMILK_PR_POLL_MS: '5000',
  TIGERMILK_RETRY_BASE_MS: '5000',
})
const task = (id: number) => s.api<TaskDetail>('GET', `/api/tasks/${id}`)
const until = (id: number, states: string[]) =>
  waitFor(async () => {
    const t = await task(id)
    if (t.state === 'failed' && !states.includes('failed')) throw new Error(`task ${id} failed: ${t.error}`)
    return states.includes(t.state) && t
  }, 15 * 60_000, () => `task ${id} never reached ${states.join('/')}`)
const results: string[] = []
const check = (ok: boolean, what: string) => {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${what}`)
  step(`${ok ? 'PASS' : 'FAIL'} ${what}`)
}

try {
  const repo = await s.api('POST', '/api/repos', { path: dir })
  check(repo.github === slug, `repo detected as ${repo.github} from its origin URL`)

  // ---- 1. M1 review of the outside PR
  const r = await s.api<Review>('POST', '/api/reviews/pull', { repo: dir, number: outsidePr })
  check(r.pr?.number === outsidePr && r.files.some((f) => f.path === 'src/math.js' && f.class === 'important'), 'M1: PR fetched from GitHub and classified (src/math.js important)')
  const done = await waitFor(async () => { const x = await s.api<Review>('GET', `/api/reviews/${r.key}`); return x.aiStatus !== 'pending' && x.notesStatus !== 'pending' && x }, 5 * 60_000)
  check(done.aiStatus === 'done' && !!done.overview?.overall, `M1: AI overview: ${done.overview?.overall ?? done.aiError}`)
  const notes = done.files.find((f) => f.path === 'src/math.js')?.notes?.notes ?? []
  check(notes.length > 0, `M1: notes on src/math.js: ${notes.map((n) => n.title).join('; ')}`)
  const ask = await s.api('POST', `/api/reviews/${r.key}/ask`, { file: 'src/math.js', symbol: 'multiply', question: 'Does the PR description match what this does?' })
  check(!ask.messages[1].text.startsWith('⚠'), `M1: Ask answered with the PR description as context: ${ask.messages[1].text.slice(0, 140).replace(/\n/g, ' ')}`)

  // ---- 2. task → Tigermilk opens a PR → Tigermilk merges it
  const t1 = await s.api('POST', '/api/tasks', { repoId: repo.id, title: 'Add a subtract function', body: 'Add subtract(a, b) to src/math.js with a test.', start: true })
  let d = await until(t1.id, ['awaiting_review'])
  step(`task ${t1.id} ready for review (verify ${d.verify?.ok ? 'passed' : 'failed'})`)
  await waitFor(async () => (await s.api<Review>('GET', `/api/reviews/${d.reviewKey}`)).aiStatus !== 'pending', 5 * 60_000)
  const rv = await s.api<Review>('GET', `/api/reviews/${d.reviewKey}`)
  for (const f of rv.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${rv.key}/files`, { path: f.path, reviewed: true })
  await s.api('POST', `/api/reviews/${rv.key}/decision`, { decision: 'approved' })
  d = await until(t1.id, ['ready_to_merge'])
  const pr1 = JSON.parse(gh('pr', 'view', String(d.pr!.number), '-R', slug, '--json', 'state,headRefName,title,body'))
  check(pr1.state === 'OPEN' && pr1.headRefName === d.branch && /Acceptance criteria/.test(pr1.body), `M3: Tigermilk pushed ${d.branch} and opened PR #${d.pr!.number} on GitHub`)
  await s.api('POST', `/api/tasks/${t1.id}/merge`)
  d = await task(t1.id)
  const merged1 = JSON.parse(gh('pr', 'view', String(d.pr!.number), '-R', slug, '--json', 'state'))
  check(d.state === 'done' && merged1.state === 'MERGED', `M3: Merge in Tigermilk merged PR #${d.pr!.number} on GitHub (state ${merged1.state})`)
  const mainJs = gh('api', `repos/${slug}/contents/src/math.js`, '-H', 'Accept: application/vnd.github.raw')
  check(/subtract/.test(mainJs), 'M3: main on GitHub now has subtract')

  // ---- 3 + 4. PRs merged / closed on GitHub directly (new tasks start from the updated main)
  execFileSync('git', ['-C', dir, '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', 'pull', '-q', '--ff-only', 'origin', 'main'])
  const t2 = await s.api('POST', '/api/tasks', { repoId: repo.id, title: 'Add a negate function', body: 'Add negate(a) to src/math.js with a test.', start: true })
  const t3 = await s.api('POST', '/api/tasks', { repoId: repo.id, title: 'Add a square function', body: 'Add square(a) to src/math.js with a test.', start: true })
  for (const id of [t2.id, t3.id]) {
    const x = await until(id, ['awaiting_review'])
    await waitFor(async () => (await s.api<Review>('GET', `/api/reviews/${x.reviewKey}`)).aiStatus !== 'pending', 5 * 60_000)
    const rr = await s.api<Review>('GET', `/api/reviews/${x.reviewKey}`)
    for (const f of rr.files.filter((y) => y.class === 'important')) await s.api('PATCH', `/api/reviews/${rr.key}/files`, { path: f.path, reviewed: true })
    await s.api('POST', `/api/reviews/${rr.key}/decision`, { decision: 'approved' })
  }
  const d2 = await until(t2.id, ['ready_to_merge'])
  const d3 = await until(t3.id, ['ready_to_merge'])
  gh('pr', 'merge', String(d2.pr!.number), '-R', slug, '--merge')
  gh('pr', 'close', String(d3.pr!.number), '-R', slug)
  step(`merged PR #${d2.pr!.number} and closed PR #${d3.pr!.number} with gh; waiting for Tigermilk to notice`)
  const after2 = await until(t2.id, ['done'])
  check(after2.state === 'done' && after2.approvals.some((a) => a.comment === 'merged on GitHub'), `poller: PR #${d2.pr!.number} merged on GitHub → task done`)
  const after3 = await until(t3.id, ['failed'])
  check(/closed on GitHub without merging/.test(after3.error ?? ''), `poller: PR #${d3.pr!.number} closed on GitHub → task failed with the reason`)

  const leaked = readFileSync(join(s.dataDir, 'tigermilk.db')).includes(Buffer.from('gho_')) || /gh[op]_[A-Za-z0-9]{20,}/.test(s.output())
  check(!leaked, 'no GitHub token in the database or server output')
} catch (e) {
  results.push(`FAIL ${(e as Error).message}`)
  console.error('ERROR:', (e as Error).message)
  console.error(s.output().slice(-3000).replace(/gh[ops]_[A-Za-z0-9]+/g, '[token]'))
} finally {
  await s.stop()
  console.log(`\nRepository: https://github.com/${slug} (private). Delete it with: gh auth refresh -s delete_repo && gh repo delete ${slug} --yes`)
  console.log(results.join('\n'))
  process.exitCode = results.every((r) => r.startsWith('PASS')) ? 0 : 1
}
