// Discussions: talk to an agent, HTML cards, and the ways out (pull request, task). Real server, fake CLIs.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { addOrigin, git, makeRepo, startServer, waitFor, writeFiles, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'
import { readQuestions } from '../../shared/questions.ts'
import type { AgentModels, Discussion, DiscussionDetail, HandoffDraft, Review, ServerEvent, Task, TaskDetail } from '../../shared/types.ts'

const servers: TestServer[] = []
const closers: (() => unknown)[] = []
after(async () => {
  await Promise.all(servers.map((s) => s.stop()))
  for (const c of closers) c()
})

const YAML = (host: string, verify: string) => `version: 1
agents: { default: claude, spec: claude, implement: claude, review: claude }
limits: { max_parallel_runs: 2, reserve_for_review: 85%, max_retries: 2 }
importance:
  - path: "src/billing/**"
    class: important
  - default: boring
gates: { spec_approval: true, code_review: important_only, merge: human }
verify:
  commands: ["${verify}"]
git: { host: ${host}, branch_prefix: tigermilk/ }
`

async function setup({ github = false, files = {} as Record<string, string>, extra = '', verify = 'test -f src/billing/charge.ts', env = {} as Record<string, string> } = {}) {
  const repo = makeRepo({ 'tigermilk.yaml': YAML(github ? 'github' : 'none', verify) + extra, 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n', ...files })
  const bare = github ? addOrigin(repo) : ''
  if (github) {
    git(repo, 'push', '-q', 'origin', 'main')
    const gh = await startFakeGitHub({ repos: { 'me/shop': bare }, token: 'tok' })
    closers.push(() => gh.close())
    env = { TIGERMILK_GITHUB_API: gh.url, GITHUB_TOKEN: 'tok', ...env }
  }
  const s = await startServer(env)
  servers.push(s)
  const r = await s.api('POST', '/api/repos', { path: repo })
  if (github) await s.api('PATCH', `/api/repos/${r.id}`, { github: 'me/shop' })
  return { s, repo, bare, repoId: r.id as number, env }
}

const get = (s: TestServer, id: number) => s.api<DiscussionDetail>('GET', `/api/discussions/${id}`)
const until = (s: TestServer, id: number, ok: (d: DiscussionDetail) => unknown, what = 'the wanted state') =>
  waitFor(async () => {
    const d = await get(s, id)
    return ok(d) ? d : undefined
  }, 15_000, () => `discussion ${id} never reached ${what}\n${s.output().slice(-2000)}`)
const idle = (s: TestServer, id: number, answers = 1) =>
  until(s, id, (d) => d.status === 'idle' && d.messages.filter((m) => m.role === 'agent').length >= answers, `idle after ${answers} answers`)
const start = (s: TestServer, repoId: number, text: string, agent?: string) => s.api<Discussion>('POST', '/api/discussions', { repoId, text, agent })
const say = (s: TestServer, id: number, text: string) => s.api('POST', `/api/discussions/${id}/messages`, { text })
/** Mark the important files as read, then approve. */
async function approve(s: TestServer, key: string) {
  const r = await waitFor(async () => {
    const x = await s.api<Review>('GET', `/api/reviews/${key}`)
    return x.aiStatus !== 'pending' && x
  })
  for (const f of r.files.filter((x) => x.class === 'important')) await s.api('PATCH', `/api/reviews/${key}/files`, { path: f.path, reviewed: true })
  await s.api('POST', `/api/reviews/${key}/decision`, { decision: 'approved' })
}
const asking = async (s: TestServer) => (await s.api<Discussion[]>('GET', '/api/discussions'))[0].asking
const talk = (s: TestServer) => s.calls().filter((c) => c.kind === 'discuss')
const textOf = (d: DiscussionDetail, i: number) => { const p = d.messages.at(i)!.parts[0]; return p.kind === 'text' ? p.text : p.kind }

test('talk to an agent: its own worktree, one session, live text', async () => {
  const { s, repo, repoId } = await setup()
  const events: ServerEvent[] = []
  const stream = await fetch(`${s.url}/api/events`)
  void (async () => {
    let buf = ''
    for await (const c of stream.body!) {
      buf += Buffer.from(c).toString()
      const lines = buf.split('\n')
      buf = lines.pop()!
      for (const l of lines) if (l.startsWith('data: ')) events.push(JSON.parse(l.slice(6)))
    }
  })().catch(() => {})

  s.script([{ kind: 'discuss', nth: 1, sleepMs: 400 }])
  const d0 = await start(s, repoId, 'How do retries work?\nIn detail.')
  assert.equal(d0.title, 'How do retries work?')
  let d = await idle(s, d0.id)
  assert.match(textOf(d, -1), /retries\*\* up to 3 times/)
  assert.equal(d.unpushed, false)
  assert.match(d.prProblem!, /git\.host is none/)

  const live = events.filter((e) => e.type === 'discussion_live')
  assert.deepEqual([live[0]?.discussionId, live[0]?.at, live[0]?.text], [d.id, 0, 'Let me look at'], 'the text shows while it is written')

  await say(s, d.id, 'Also on timeouts?')
  d = await idle(s, d.id, 2)
  assert.equal(textOf(d, -1), 'Yes, that works too.')
  const [a, b] = talk(s)
  assert.equal(b.resume, a.session)
  assert.equal(b.prompt.trim(), 'Also on timeouts?')
  assert.notEqual(a.cwd, repo, 'never in your own checkout')
  assert.deepEqual((await s.api<Discussion[]>('GET', '/api/discussions')).map((x) => x.id), [d.id])

  assert.equal((await s.raw('POST', '/api/discussions', { repoId, text: ' ' })).status, 400)
  assert.equal((await s.raw('POST', '/api/discussions', { repoId, text: 'x', agent: 'other' })).status, 400)
  assert.equal((await s.raw('GET', '/api/discussions/99')).status, 404)
})

test('codex answers too, and keeps its session', async () => {
  const { s, repoId } = await setup()
  const { id } = await start(s, repoId, 'How do retries work?', 'codex')
  await idle(s, id)
  await say(s, id, 'And then?')
  await idle(s, id, 2)
  const [a, b] = talk(s)
  assert.equal(a.provider, 'codex')
  assert.deepEqual((await get(s, id)).used, { tokens: 642, costUsd: 0, context: 10, ms: (await get(s, id)).messages.at(-1)!.work!.ms })
  assert.ok(b.resume)
})

test('Codex stays open: a message, another model and a stop need no restart', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'discuss', nth: 4, sleepMs: 8000 }])
  const { id } = await start(s, repoId, 'Look into retries [fake:slow]', 'codex')
  await until(s, id, (d) => d.live.text)
  await say(s, id, 'Only for refunds')
  let d = await until(s, id, (x) => x.status === 'idle')
  assert.deepEqual(talk(s).map((c) => c.prompt.trim()), ['Look into retries [fake:slow]', 'Only for refunds'], 'nothing is said twice')
  assert.deepEqual(d.messages.map((m) => m.role), ['you', 'you', 'agent', 'tool', 'agent'])
  assert.equal(textOf(d, 2), 'Let me look at', 'what it had written stays')

  await s.api('PATCH', `/api/discussions/${id}`, { model: 'gpt-y', effort: 'high' })
  await say(s, id, 'And timeouts?')
  await idle(s, id, 3)
  const { args } = talk(s)[2]
  assert.deepEqual([args[args.indexOf('--model') + 1], args[args.indexOf('--effort') + 1]], ['gpt-y', 'high'])

  await say(s, id, 'More')
  await waitFor(() => talk(s).length === 4)
  await say(s, id, 'Wait')
  await s.api('POST', `/api/discussions/${id}/stop`)
  d = await get(s, id)
  assert.deepEqual([d.status, textOf(d, -1)], ['idle', 'You stopped the agent'])
  assert.equal((await s.raw('POST', `/api/discussions/${id}/continue`)).status, 409)
  await say(s, id, 'Last')
  await idle(s, id, 4)
  assert.equal(talk(s).at(-1).prompt.trim(), 'Last')
  assert.equal(new Set(talk(s).map((c) => c.parent)).size, 1, 'one app-server all along')
})

test('Claude stays open: a message, another model and a stop need no restart', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'discuss', nth: 1, sleepMs: 4000 }, { kind: 'discuss', nth: 3, sleepMs: 8000 }])
  const { id } = await start(s, repoId, 'Look into retries')
  await until(s, id, (d) => d.live.text)
  await say(s, id, 'Only for refunds')
  await s.api('PATCH', `/api/discussions/${id}`, { model: 'opus' })
  let d = await idle(s, id, 2)
  assert.deepEqual(talk(s).map((c) => c.prompt.trim()), ['Look into retries', 'Only for refunds'], 'nothing is cut off or said twice')
  assert.equal(talk(s)[1].args[talk(s)[1].args.indexOf('--model') + 1], 'opus')
  assert.equal(d.used!.tokens, 300)

  await say(s, id, 'More')
  await until(s, id, (x) => x.live.text)
  await s.api('POST', `/api/discussions/${id}/stop`)
  d = await get(s, id)
  assert.deepEqual([d.status, textOf(d, -2), textOf(d, -1)], ['idle', 'Let me look at', 'You stopped the agent'])
  await say(s, id, 'And now?')
  await idle(s, id, 4)

  // A message that waits when you press stop is not answered after it.
  s.script([{ kind: 'discuss', nth: 5, sleepMs: 8000 }])
  await say(s, id, 'Again')
  await until(s, id, (x) => x.live.text)
  await say(s, id, 'Wait')
  await s.api('POST', `/api/discussions/${id}/stop`)
  await say(s, id, 'Last')
  await idle(s, id, 6)
  assert.deepEqual(talk(s).slice(2).map((c) => c.prompt.trim()), ['More', 'And now?', 'Again', 'Last'])
  assert.equal(new Set(talk(s).map((c) => c.session)).size, 1, 'one session all along')
  // Every call came from the same open CLI until the last stop, which had to end it.
  assert.equal(new Set(talk(s).slice(0, 5).map((c) => c.parent)).size, 1)
  assert.notEqual(talk(s)[5].parent, talk(s)[0].parent)
})

test('Claude asks you to choose; the answer is your next message', async () => {
  const { s, repoId } = await setup()
  const { id } = await start(s, repoId, 'Ask me first')
  const d = await idle(s, id, 2)
  const asked = readQuestions(textOf(d, 1))!
  assert.deepEqual([asked[0].question, asked[0].options.map((o) => o.label)], ['How long may a retry wait?', ['Short', 'Long']])
  assert.equal(await asking(s), true)
  await say(s, id, 'Short')
  assert.equal(await asking(s), false)
  await idle(s, id, 3)
  assert.equal(talk(s).at(-1).prompt.trim(), 'Short')
  assert.equal(await asking(s), false)
})

test('Codex asks you to choose too', async () => {
  const { s, repoId } = await setup()
  const { id } = await start(s, repoId, 'Ask me first', 'codex')
  const d = await idle(s, id, 2)
  const asked = readQuestions(d.messages.filter((m) => m.role === 'agent').map((m) => (m.parts[0].kind === 'text' ? m.parts[0].text : ''))[0])!
  assert.deepEqual([asked[0].question, asked[0].options.map((o) => o.label)], ['How long may a retry wait?', ['Short', 'Long']])
  assert.equal(await asking(s), true)
  await say(s, id, 'Short')
  assert.equal(await asking(s), false)
  await idle(s, id, 3)
  assert.equal(talk(s).at(-1).prompt.trim(), 'Short')
  assert.equal(await asking(s), false)
})

test('Claude starts subagents that only read; the chat shows what each one does', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'discuss', nth: 1, sleepMs: 1000 }, { kind: 'discuss', nth: 2, sleepMs: 8000 }])
  const { id } = await start(s, repoId, 'Use subagents to look into retries')
  const subagents = (d: DiscussionDetail) => d.messages.flatMap((m) => m.subagent ?? [])
  const at = (steps: string[], state: string, report?: string) => ({ state, steps, ...(report && { report }) })
  let d = await until(s, id, (x) => subagents(x).filter((h) => h.steps.length).length === 2)
  assert.deepEqual(subagents(d), [{ title: 'Find the retry code', ...at(['Grep retry'], 'running') }, { title: 'Find its tests', ...at(['Grep charge.test'], 'running') }])
  d = await idle(s, id)
  assert.deepEqual(subagents(d).map((h) => [h.state, h.report]), [['completed', 'It is in `src/billing/retry.ts:5`.'], ['failed', 'Ran out of time.']])
  assert.deepEqual(d.messages.map((m) => m.role), ['you', 'subagent', 'subagent', 'agent'], 'their own talk stays out of the chat')
  assert.equal(d.used!.tokens, 2150, 'their tokens count')

  await say(s, id, 'Use subagents again')
  await until(s, id, (x) => subagents(x).length === 4)
  await s.api('POST', `/api/discussions/${id}/stop`)
  assert.deepEqual(subagents(await get(s, id)).slice(2).map((h) => h.state), ['stopped', 'stopped'])
})

test('subagents saved under their old role are still shown after a start', async () => {
  const { s, repoId } = await setup()
  const { id } = await start(s, repoId, 'Use subagents to look into retries')
  const before = (await idle(s, id)).messages
  await s.stop()
  const file = join(s.dataDir, 'tigermilk.db')
  const old = new DatabaseSync(file)
  old.exec("UPDATE discussion_messages SET role = 'helper' WHERE role = 'subagent'")
  old.close()
  for (let n = 0; n < 2; n++) {
    const again = await startServer({ TIGERMILK_DATA_DIR: s.dataDir })
    servers.push(again)
    assert.deepEqual((await get(again, id)).messages, before)
    await again.stop()
  }
})

test('shows what the replies took, and answers with the picked model', async () => {
  const { s, repoId } = await setup()
  const d0 = await s.api<Discussion>('POST', '/api/discussions', { repoId, text: 'Hi', model: 'opus', effort: 'high' })
  let d = await idle(s, d0.id)
  assert.deepEqual([d.model, d.effort], ['opus', 'high'])
  assert.deepEqual([d.used!.tokens, d.used!.costUsd, d.used!.context], [150, 0.01, 4])
  assert.equal(d.messages.at(-1)!.work!.tokens, 150)

  await s.api('PATCH', `/api/discussions/${d.id}`, { model: 'haiku', effort: '' })
  await say(s, d.id, 'And?')
  d = await idle(s, d.id, 2)
  assert.deepEqual([d.used!.tokens, d.used!.costUsd], [300, 0.02], 'tokens add up; the CLI already adds up the cost')
  const flag = (i: number, name: string) => { const a: string[] = talk(s)[i].args; return a.includes(name) ? a[a.indexOf(name) + 1] : undefined }
  assert.deepEqual([flag(0, '--model'), flag(0, '--effort'), flag(1, '--model'), flag(1, '--effort')], ['opus', 'high', 'haiku', undefined])

  assert.equal((await s.raw('PATCH', `/api/discussions/${d.id}`, { model: '--help' })).status, 400)

  // The picker shows what the CLIs list, with versions, and which one answers when none is picked.
  const [claude, codex] = await s.api<AgentModels[]>('GET', `/api/repos/${repoId}/models`)
  assert.deepEqual([claude.default, claude.models.map((m) => m.name)], ['sonnet', ['Opus 5.5', 'Sonnet 5', 'Haiku 4.5']])
  assert.deepEqual(codex, { agent: 'codex', default: 'gpt-x', models: [{ value: 'gpt-x', name: 'GPT-X 1.0', efforts: ['low', 'high'] }] })
})

test('images go to the agent as files, and never count as changed code', async () => {
  const { s, repoId } = await setup()
  const png = `data:image/png;base64,${Buffer.from('pixels').toString('base64')}`
  const d0 = await s.api<Discussion>('POST', '/api/discussions', { repoId, text: 'Look', images: [png] })
  await idle(s, d0.id)
  await s.api('POST', `/api/discussions/${d0.id}/messages`, { text: 'And this', images: [png] })
  const d = await idle(s, d0.id, 2)
  for (const c of talk(s)) {
    const path = c.prompt.match(/Attached images: (\S+\.png)/)![1]
    assert.equal(readFileSync(join(c.cwd, path), 'utf8'), 'pixels')
  }
  assert.deepEqual([d.changes, d.unpushed], [[], false])

  assert.equal((await s.raw('POST', '/api/discussions', { repoId, text: 'x', images: ['data:text/html;base64,AA'] })).status, 400)
  assert.equal((await s.api<Discussion[]>('GET', '/api/discussions')).length, 1, 'a refused image leaves no empty discussion')
})

test('an HTML page is a sealed card at an address nobody can guess', async () => {
  const { s, repoId } = await setup()
  const { id } = await start(s, repoId, 'Show the waits as a page')
  const d = await idle(s, id)
  const parts = d.messages.at(-1)!.parts
  assert.deepEqual(parts.map((p) => p.kind), ['text', 'html', 'text'])
  const card = parts[1] as { title: string; url: string }
  assert.equal(card.title, 'Retry timeline')
  assert.match(card.url, /^\/html\/[0-9a-f]{32}$/)
  const res = await fetch(s.url + card.url)
  const csp = res.headers.get('content-security-policy')!
  assert.match(csp, /^sandbox allow-scripts /)
  assert.doesNotMatch(csp, /allow-same-origin/)
  assert.match(csp, /frame-ancestors 'self'/)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  const html = await res.text()
  assert.ok(html.indexOf('--accent:') < html.indexOf('.bar {'), "the page's own styles win")
  assert.equal((await fetch(`${s.url}/html/${'0'.repeat(32)}`)).status, 404)

  // A sealed page sends `Origin: null`: it must not be able to change anything.
  const status = await new Promise((resolve, reject) => {
    const req = request(`${s.url}/api/discussions/${id}/messages`, { method: 'POST', headers: { origin: 'null', 'content-type': 'text/plain' } }, (r) => resolve(r.statusCode))
    req.on('error', reject)
    req.end('{"text":"hi"}')
  })
  assert.equal(status, 403)

  await s.api('DELETE', `/api/discussions/${id}`)
  assert.equal((await fetch(s.url + card.url)).status, 404)
})

test('waits for the plan limit and goes on; survives a restart and a lost session', async () => {
  const { s, repoId, env } = await setup()
  s.script([{ kind: 'discuss', nth: 1, action: 'limit', resetInMs: 1500 }, { kind: 'discuss', nth: 3, sleepMs: 20_000 }])
  const { id } = await start(s, repoId, 'How do retries work?')
  const waiting = await until(s, id, (d) => d.status === 'waiting_limit')
  assert.ok(waiting.limitUntil! > Date.now() - 1000)
  await idle(s, id)
  assert.match(talk(s)[1].prompt, /How do retries work\?/)

  await say(s, id, 'Go deeper')
  await until(s, id, (d) => d.live.text)
  await s.stop()
  const s2 = await startServer({ ...env, TIGERMILK_DATA_DIR: s.dataDir, FAKE_AGENT_DIR: s.agentDir })
  servers.push(s2)
  assert.equal((await get(s2, id)).status, 'interrupted')
  await s2.api('POST', `/api/discussions/${id}/continue`)
  await idle(s2, id, 2)
  assert.match(talk(s).at(-1).prompt, /interrupted before you finished[\s\S]*Go deeper/)
})

test('an agent error shows, and Continue tries again', async () => {
  const { s, repoId } = await setup()
  s.script([{ kind: 'discuss', nth: 1, action: 'error' }])
  const { id } = await start(s, repoId, 'Hi')
  const d = await until(s, id, (x) => x.status === 'interrupted')
  assert.equal(d.messages.at(-1)!.role, 'error')
  await s.api('POST', `/api/discussions/${id}/continue`)
  await idle(s, id)
})

test('open a pull request: checks, review, changes, update, merge', async () => {
  const { s, repo, bare, repoId, env } = await setup({ github: true, files: { '.tigermilk/prompts/pull-request-discussion.md': '{{about}}\n\nOurs: {{title}}\n' } })
  const { id } = await start(s, repoId, 'How do retries work?')
  await idle(s, id)
  const act = (what: string, body?: unknown) => s.raw('POST', `/api/discussions/${id}/${what}`, body)
  assert.equal((await act('pr', { title: 'x' })).status, 409, 'nothing changed yet')
  await say(s, id, 'Please fix it')
  let d = await idle(s, id, 2)
  assert.equal(d.unpushed, true)
  assert.deepEqual(d.changes.map((c) => c.path), ['src/billing/feature.ts'])

  const draft = await s.api<HandoffDraft>('POST', `/api/discussions/${id}/draft`, { kind: 'pr' })
  assert.equal(draft.title, 'Retry failed charges')
  assert.match(s.calls().at(-1).prompt, /src\/billing\/feature\.ts \(added/)
  await s.api('POST', `/api/discussions/${id}/pr`, draft)
  d = await until(s, id, (x) => x.checks?.status === 'passed')
  assert.deepEqual([d.pr!.number, d.pr!.state, d.unpushed], [1, 'open', false])
  const pull = await (await fetch(`${env.TIGERMILK_GITHUB_API}/repos/me/shop/pulls/1`, { headers: { authorization: 'Bearer tok' } })).json() as { body: string }
  assert.equal(pull.body, `${draft.body}\n\nOurs: Retry failed charges`)
  assert.equal(git(repo, 'log', '-1', '--format=%s', d.branch!), 'Retry failed charges')

  // Merge waits for the review. Asking for changes there reaches the agent here.
  assert.match((await act('merge')).body.error, /review the code first/)
  const rv = await s.api<Review>('GET', `/api/reviews/${d.reviewKey}`)
  assert.equal(rv.discussionId, id)
  await s.api('POST', `/api/reviews/${d.reviewKey}/decision`, { decision: 'changes_requested', comment: 'Fix the name' })
  d = await until(s, id, (x) => x.status === 'idle' && x.unpushed && x.messages.filter((m) => m.role === 'agent').length === 3)
  assert.match(talk(s).at(-1).prompt, /Changes I want on the pull request:\nFix the name/)
  assert.equal((await act('merge')).status, 409)

  await s.api('POST', `/api/discussions/${id}/pr`, {})
  d = await until(s, id, (x) => x.checks?.status === 'passed' && !x.unpushed)
  assert.equal(d.pr!.number, 1, 'the same pull request')
  assert.equal(d.approval, undefined, 'new code, new review')
  await approve(s, d.reviewKey!)
  writeFiles(repo, { 'tigermilk.yaml': 'git: { merge_method: squash }\n' })
  await s.api('POST', `/api/discussions/${id}/merge`)
  d = await get(s, id)
  assert.equal(d.pr!.state, 'merged')
  assert.match(git(bare, 'log', 'main', '--format=%s'), /^Retry failed charges \(#1\)\n/)

  // The agent hears of it with the next message, and only once.
  await say(s, id, 'Is it on main?')
  await idle(s, id, 4)
  assert.equal(talk(s).at(-1).prompt.trim(), 'What happened since your last reply:\n- Updated PR #1\n- Merged PR #1\n\nIs it on main?')
  await say(s, id, 'Thanks')
  await idle(s, id, 5)
  assert.equal(talk(s).at(-1).prompt.trim(), 'Thanks')
})

test('the agent knows about a merge on GitHub a moment ago', async () => {
  const { s, repoId, env } = await setup({ github: true })
  const { id } = await start(s, repoId, 'fix it')
  await idle(s, id)
  await s.api('POST', `/api/discussions/${id}/pr`, { title: 'Try' })
  await until(s, id, (x) => x.checks?.status === 'passed')
  const res = await fetch(`${env.TIGERMILK_GITHUB_API}/repos/me/shop/pulls/1/merge`, { method: 'PUT', headers: { authorization: 'Bearer tok' }, body: '{"merge_method":"merge"}' })
  assert.equal(res.status, 200)
  await say(s, id, 'Is it on main?')
  const d = await idle(s, id, 2)
  assert.equal(d.pr!.state, 'merged')
  assert.match(talk(s).at(-1).prompt, /- Opened PR #1\n- Merged PR #1\n\nIs it on main\?/)
})

test('failed checks block the merge', async () => {
  const { s, repoId } = await setup({ github: true, verify: 'echo broken; exit 3' })
  const { id } = await start(s, repoId, 'fix it')
  await idle(s, id)
  await s.api('POST', `/api/discussions/${id}/pr`, { title: 'Try' })
  const d = await until(s, id, (x) => x.checks?.status === 'failed')
  assert.equal(d.checks!.results[0].exitCode, 3)
  assert.match(d.checks!.results[0].output, /broken/)
  await approve(s, d.reviewKey!)
  assert.match((await s.raw('POST', `/api/discussions/${id}/merge`)).body.error, /checks have not passed/)
})

test('make a task: it runs in the pipeline and remembers where it came from', async () => {
  const { s, repo, repoId } = await setup()
  const { id } = await start(s, repoId, 'fix it')
  const before = await idle(s, id)
  const draft = await s.api<HandoffDraft>('POST', `/api/discussions/${id}/draft`, { kind: 'task' })
  const t = await s.api<Task>('POST', `/api/discussions/${id}/task`, draft)
  assert.equal(t.discussionId, id)
  await waitFor(async () => (await s.api<TaskDetail>('GET', `/api/tasks/${t.id}`)).state === 'awaiting_spec_approval')
  assert.deepEqual((await get(s, id)).tasks.map((x) => [x.id, x.title]), [[t.id, 'Retry failed charges']])

  // Deleting the discussion cleans up its code and leaves the task.
  await s.api('DELETE', `/api/discussions/${id}`)
  assert.equal((await s.raw('GET', `/api/discussions/${id}`)).status, 404)
  assert.equal(git(repo, 'branch', '--list', before.branch!), '')
  assert.ok(!existsSync(join(s.dataDir, 'worktrees', `discussion-${id}`)))
  assert.equal((await s.api<TaskDetail>('GET', `/api/tasks/${t.id}`)).discussionId, undefined)
})

test('tigermilk.yaml sets the agent, model, effort, tools and subagents of a discussion; an edit counts from the next message', async () => {
  const { s, repo, repoId } = await setup({ files: { 'CLAUDE.md': 'We use Vue.\n' } })
  const file = (rest: string) => writeFiles(repo, { 'tigermilk.yaml': `version: 1\ngit: { host: none }\n${rest}` })
  file('agents: { default: codex, discussion: { use: claude, model: opus, effort: high } }\ntools: { discuss: [Read, Grep] }')
  const list = await s.api<AgentModels[]>('GET', `/api/repos/${repoId}/models`)
  assert.deepEqual([list[0].agent, list[0].default, list[0].effort], ['claude', 'opus', 'high'])

  const d = await start(s, repoId, 'Hi')
  assert.equal(d.agent, 'claude')
  await idle(s, d.id)
  const flag = (i: number, name: string) => { const a: string[] = talk(s)[i].args; return a[a.indexOf(name) + 1] }
  assert.deepEqual(['--model', '--effort', '--tools'].map((n) => flag(0, n).replace(',AskUserQuestion', '')), ['opus', 'high', 'Read,Grep,Agent'])

  file('agents: { default: claude }\ninstructions: [CLAUDE.md]\ndiscussions: { subagents: 0 }')
  await say(s, d.id, 'And now?')
  await idle(s, d.id, 2)
  assert.match(flag(1, '--append-system-prompt'), /We use Vue\.$/)
  assert.ok(!flag(1, '--tools').includes('Agent'))
  assert.equal(talk(s)[1].resume, talk(s)[0].session, 'the talk goes on')
})
