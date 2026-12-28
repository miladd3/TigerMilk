#!/usr/bin/env node
// Fake `claude` CLI for tests: same stream-json events as the real one (see docs/notes/claude-stream-json.md).
// Control with FAKE_AGENT_DIR: it reads script.json ([{ kind, nth?, action?, ... }]) and appends each call to calls.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, matchesGlob } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'

export type Kind = 'spec' | 'implement' | 'review' | 'step' | 'overview' | 'notes' | 'scope' | 'why' | 'ask' | 'discuss' | 'draft'
export interface Step {
  kind: Kind
  /** Apply only to the nth call of this kind (1-based). Omit for every call. */
  nth?: number
  /** linger: after the answer, stay alive with a child holding the output open (a forgotten background command). */
  action?: 'limit' | 'error' | 'question' | 'fail_review' | 'empty' | 'linger'
  /** For limit: reset this many ms from now (omit to give no reset time). */
  resetInMs?: number
  /** For implement and discuss: files to write (path → content). */
  writeFiles?: Record<string, string>
  /** Replace the structured output. */
  output?: unknown
  /** For discuss: the reply. */
  text?: string
  sleepMs?: number
}

/** What the calls of a session took so far. Like the real CLI's, it goes on after --resume, and it alone counts subagents. */
function usageOf(session: string | undefined, subagents = 0) {
  const file = join(process.env.FAKE_AGENT_DIR ?? '/tmp/fake-agent', 'calls.jsonl')
  const calls = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l && JSON.parse(l).session === session).length : 0
  return { total_cost_usd: 0.01 * calls, modelUsage: { fake: { contextWindow: 200_000, inputTokens: 100 * calls + 1000 * subagents, outputTokens: 50 * calls } } }
}

const args = process.argv.slice(2)
if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = !process.env.FAKE_CLAUDE_LOGGED_OUT || existsSync(join(process.env.FAKE_AGENT_DIR!, 'logged-in'))
  console.log(JSON.stringify({ loggedIn, authMethod: 'claude.ai' }))
  process.exit(0)
}
if (args[0] === '--version') {
  console.log('9.9.9 (fake claude)')
  process.exit(0)
}
// Kept open, as the Agent SDK does: each message is answered by a fake of its own in the same session.
if (args.includes('--input-format')) {
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
  const models = [['default', 'claude-opus-5-5'], ['opus', 'claude-opus-5-5'], ['sonnet', 'claude-sonnet-5'], ['haiku', 'claude-haiku-4-5-20251001']]
    .map(([value, resolvedModel]) => ({ value, resolvedModel, displayName: value, description: '', supportedEffortLevels: value === 'haiku' ? undefined : efforts }))
  const say = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n')
  const opt = Object.fromEntries(args.map((a) => a.split(/=(.*)/s).slice(0, 2)))
  let session: string | undefined = opt['--resume']
  let model: string = opt['--model']
  let effort: string | undefined = opt['--effort']
  let system = ''
  let child: ReturnType<typeof spawn> | undefined
  let asked: (() => void) | undefined
  const queue: { uuid: string; text: string }[] = []

  async function next() {
    const m = queue.shift()
    if (!m) return
    say({ type: 'user', uuid: m.uuid, isReplay: true, message: { role: 'user', content: m.text }, parent_tool_use_id: null, session_id: session })
    if (/ask me/i.test(m.text)) {
      const q = (question: string, header: string, multiSelect: boolean, ...labels: string[]) => ({ question, header, multiSelect, options: labels.map((label) => ({ label, description: `Goes for ${label.toLowerCase()}.` })) })
      const questions = [q('How long may a retry wait?', 'Wait', false, 'Short', 'Long'), ...(/ask me two/i.test(m.text) ? [q('Which errors count?', 'Errors', true, '502', 'Timeout')] : [])]
      const answered = new Promise<void>((r) => (asked = r))
      say({ type: 'control_request', request_id: `ask-${m.uuid}`, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions }, tool_use_id: 'ask' } })
      await answered
    }
    const args = ['-p', '--tools', opt['--tools'], '--model', model, ...(effort ? ['--effort', effort] : []), '--include-partial-messages', '--append-system-prompt', system, ...(session ? ['--resume', session] : [])]
    const c = child = spawn(process.execPath, [process.argv[1], ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
    const ended = new Promise((r) => c.once('exit', r))
    c.stdin!.end(m.text)
    let buf = ''
    for await (const chunk of c.stdout!) {
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop()!
      for (const l of lines) {
        session = JSON.parse(l).session_id ?? session
        console.log(l)
      }
    }
    await ended
    // A child that fails takes the whole CLI with it; one that was stopped does not.
    if (c.exitCode && !c.killed) process.exit(c.exitCode)
    child = undefined
    void next()
  }

  let input = ''
  for await (const chunk of process.stdin) {
    input += chunk
    const lines = input.split('\n')
    input = lines.pop()!
    for (const l of lines) {
      const m = JSON.parse(l)
      if (m.type === 'control_response') asked?.()
      if (m.type === 'user') {
        queue.push({ uuid: m.uuid, text: m.message.content })
        if (!child && queue.length === 1) void next()
      }
      if (m.type !== 'control_request') continue
      const r = m.request
      if (r.subtype === 'initialize') system = r.appendSystemPrompt ?? ''
      if (r.subtype === 'set_model') model = r.model
      if (r.subtype === 'apply_flag_settings') effort = r.settings.effortLevel ?? undefined
      say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: r.subtype === 'initialize' ? { commands: [], models } : {} } })
      if (r.subtype === 'interrupt' && child) {
        child.kill()
        say({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [], session_id: session, usage: {}, ...usageOf(session) })
      }
    }
  }
  process.exit(0)
}
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const dir = process.env.FAKE_AGENT_DIR ?? '/tmp/fake-agent'
mkdirSync(dir, { recursive: true })
const prompt = readFileSync(0, 'utf8')
const schemaText = flag('--json-schema') ?? ''
const kind: Kind = schemaText.includes('touchMap') ? 'spec'
  : schemaText.includes('"status"') ? 'implement'
  : prompt.startsWith('Your step is') ? 'step'
  : schemaText.includes('"pass"') ? 'review'
  : schemaText.includes('overall') ? 'overview'
  : schemaText.includes('"notes"') ? 'notes'
  : schemaText.includes('"asked"') ? 'scope'
  : schemaText.includes('"body"') ? 'draft'
  : flag('--append-system-prompt')?.match(/TigerMilk discussion|TigerMilk spec chat/) ? 'discuss'
  : prompt.includes('Explain in simple words why') ? 'why'
  : 'ask'
const resume = flag('--resume')
const session = resume ?? randomUUID()

const callsFile = join(dir, 'calls.jsonl')
const previous = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
const nth = previous.filter((c) => c.kind === kind).length + 1
appendFileSync(callsFile, JSON.stringify({ provider: process.env.FAKE_PROVIDER ?? 'claude', kind, nth, args, parent: process.ppid, cwd: process.cwd(), session, resume, apiKey: !!process.env.ANTHROPIC_API_KEY, secretEnv: Object.keys(process.env).filter((k) => /^(GITHUB_TOKEN|GH_TOKEN|TIGERMILK_PASSWORD|TIGERMILK_ANTHROPIC_API_KEY)$/.test(k)), prompt: prompt.slice(0, 4000) }) + '\n')

const script: Step[] = existsSync(join(dir, 'script.json')) ? JSON.parse(readFileSync(join(dir, 'script.json'), 'utf8')) : []
// Markers in the prompt (from a task title) script one task without touching script.json (used by Playwright):
// [fake:limit] → first implement call hits the limit (reset in 4 s); [fake:question] → first implement call asks a question.
// [fake:slow] → every implement call works for 6 s first (time to send it a message).
// [fake:notes] → the AI review passes but leaves two minor notes (for the follow-up card).
const markerLine = prompt.split('\n').find((l) => /\[fake:(limit|question)\]/.test(l))
const marker = markerLine?.match(/\[fake:(limit|question)\]/)?.[1]
const firstForMarker = !!markerLine && kind === 'implement' &&
  !previous.some((c) => c.kind === 'implement' && c.prompt.includes(markerLine))
const step: Step = firstForMarker
  ? { kind, action: marker as 'limit' | 'question', resetInMs: 4000 }
  : script.find((s) => s.kind === kind && (s.nth === undefined || s.nth === nth)) ?? { kind }
if ((kind === 'implement' || kind === 'discuss') && /\[fake:slow\]/.test(prompt) && !step.sleepMs) step.sleepMs = 6000
const control = existsSync(join(dir, 'control.json')) ? JSON.parse(readFileSync(join(dir, 'control.json'), 'utf8')) : {}

const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n')
const now = Math.floor(Date.now() / 1000)

out({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: session, tools: [], model: 'fake' })
if (kind === 'implement' || kind === 'spec') {
  const note = resume ? 'Picking up where I stopped, with your feedback.' : kind === 'spec' ? 'Reading the repo to write the spec.' : 'Reading the code before changing it.'
  out({ type: 'assistant', message: { content: [{ type: 'text', text: note }] }, session_id: session })
}

/** Live text, as with --include-partial-messages. */
function stream(s: string) {
  if (!args.includes('--include-partial-messages')) return
  for (const piece of s.match(/[\s\S]{1,40}/g) ?? []) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }, parent_tool_use_id: null, session_id: session })
}
if (kind === 'discuss' && step.sleepMs) stream('Let me look at')

// "use subagents": two of them, at work until the wait is over.
const subagents = kind === 'discuss' && /use subagents/i.test(prompt) && args[args.indexOf('--tools') + 1].includes('Agent') ? ['Find the retry code', 'Find its tests'] : []
subagents.forEach((description, i) => {
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `h${i}`, name: 'Agent', input: { description, prompt: description, subagent_type: 'subagent' } }] }, parent_tool_use_id: null, session_id: session })
  out({ type: 'system', subtype: 'task_started', task_type: 'local_agent', tool_use_id: `h${i}`, description, session_id: session })
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Only Claude hears this.' }, { type: 'tool_use', name: 'Grep', input: { pattern: i ? 'charge.test' : 'retry' } }] }, parent_tool_use_id: `h${i}`, session_id: session })
})

if (step.sleepMs) await new Promise((r) => setTimeout(r, step.sleepMs))
subagents.forEach((_, i) => out({ type: 'system', subtype: 'task_notification', tool_use_id: `h${i}`, status: i ? 'failed' : 'completed', summary: i ? 'Ran out of time.' : 'It is in `src/billing/retry.ts:5`.', session_id: session }))

if (step.action === 'limit') {
  const reset = step.resetInMs !== undefined ? Math.ceil((Date.now() + step.resetInMs) / 1000) : undefined
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: reset, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 1, resetsAt: reset, status: 'rejected' } } }, session_id: session })
  out({ type: 'result', subtype: 'success', is_error: true, result: reset ? `Claude AI usage limit reached|${reset}` : "You've hit your limit", session_id: session, usage: {}, total_cost_usd: 0 })
  process.exit(1)
}
if (step.action === 'error') {
  process.stderr.write('fake claude: something broke\n')
  process.exit(1)
}

const utilization = typeof control.utilization === 'number' ? control.utilization : 0.1
out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: now + 3600, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization, resetsAt: now + 3600, status: 'allowed' } } }, session_id: session })

function write(files: Record<string, string>) {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(process.cwd(), p)), { recursive: true })
    writeFileSync(join(process.cwd(), p), content)
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: p } }] }, session_id: session })
  }
}

/** A spec page as the real agent writes it: body content with an inline diagram, and a script that must never run. */
function specPage(again: boolean): string {
  const box = (x: number, t: string, s = '') => `<rect x="${x}" y="40" width="150" height="56" fill="none" stroke="currentColor" ${s}/><text x="${x + 75}" y="73" text-anchor="middle" font-size="16" fill="currentColor">${t}</text>`
  return `<h1>A failed charge tries again by itself</h1>
<p>${again ? 'Draft two: when all three tries fail, you get a notice.' : 'When the payment provider answers 502, we wait and try again, up to three times.'} The same key goes with every try, so nobody pays twice.</p>
<h2>One key covers every try</h2>
<figure><svg viewBox="0 0 640 120" role="img" aria-label="Charge, provider, paid">${box(5, 'Charge')}${box(245, 'Provider')}${box(485, 'Paid', 'style="stroke:var(--accent);stroke-width:3"')}<path d="M155 68H243M395 68H483" stroke="currentColor"/><text x="199" y="58" text-anchor="middle" font-size="14" fill="currentColor">same key</text><text x="439" y="58" text-anchor="middle" font-size="14" fill="currentColor">ok</text></svg><figcaption>A 502 goes back to Charge, three times at most.</figcaption></figure>
<h2>What could go wrong</h2><p>A provider that is down for long still fails the charge.</p>
<script>document.body.insertAdjacentHTML('beforeend', '<p>the agent script ran</p>')</script>`
}

// A page that checks what it can reach, so the tests can see that it is sealed off.
const PAGE = `<!doctype html>
<html><head><title>Retry timeline</title><style>.bar { height: 24px; background: var(--accent) } button { min-height: 36px }</style></head>
<body><p>Three tries, 7 seconds.</p><div class="bar"></div><p id="sealed"></p>
<button onclick="this.after(Object.assign(document.createElement('div'), { style: 'height: 300px', id: 'more', textContent: 'More' }))">More</button>
<script>try { document.cookie; sealed.textContent = 'open' } catch { sealed.textContent = 'sealed' }</script></body></html>`

// A website as agents write them: a reset, rem sizes, a hero as tall as the window, and storage.
const SITE = `<!doctype html>
<html><head><title>Coffee shop</title><style>* { margin: 0; padding: 0; box-sizing: border-box } body { background: #fff; color: #111 }
header { position: sticky; top: 0; background: #fff } .hero { min-height: 100vh; font-size: 2rem; background: #fde } .menu { height: 1500px }</style></head>
<body><header>Coffee</header><section class="hero"><h1>Fresh every day</h1><p id="stored"></p></section><section class="menu">Menu</section>
<script>localStorage.setItem('cups', 2); stored.textContent = localStorage.getItem('cups') + ' cups'</script></body></html>`

/** One added line of a file in the prompt's diff, to quote as proof. */
const quote = (part: string) => part.match(/^\+(?!\+)\s*(\S.*\w{4}.*)$/m)?.[1] ?? 'no such line'

function newFilePoints(path: string) {
  const diff = prompt.split(/^(?=diff --git )/m).find((d) => d.includes(`+++ b/${path}`) && d.includes('new file mode'))
  return diff ? [{ title: 'Waits longer after each try', text: 'A provider that is down gets time to recover.', evidence: quote(diff), unsure: false }] : []
}

let data: unknown
let text = ''
switch (kind) {
  case 'spec':
    data = { goal: 'Add the feature described in the task.', criteria: ['The feature works as described', 'There is a test for it'],
      touchMap: [{ path: 'src/billing/feature.ts', why: 'the feature' }, { path: 'src/billing/feature.test.ts', why: 'tests' }],
      page: /as Markdown/.test(prompt) ? `# A failed charge tries again\n\nDraft ${/Current draft:/.test(prompt) ? 'two' : 'one'} in **Markdown**.` : specPage(/Current draft:/.test(prompt)) }
    break
  case 'implement': {
    if (step.action === 'question') {
      data = { status: 'question', question: 'Should refunds also be retried?', summary: '' }
      break
    }
    const files = step.writeFiles ?? {
      'src/billing/feature.ts': `export function feature(n: number): number {\n  return helper(n) + ${nth}\n}\n\nexport function helper(n: number): number {\n  return n * 2\n}\n`,
      'src/billing/feature.test.ts': `import { feature } from './feature'\n\ntest('feature', () => {\n  expect(feature(1)).toBe(${2 + nth})\n})\n`,
    }
    // Like a real agent, it keeps away from paths the spec locks (unless the script says what to write).
    const locks = prompt.match(/^Locked by the human, do not change \(files or globs\): (.+)$/m)?.[1].split(', ') ?? []
    const allowed = step.writeFiles ? files : Object.fromEntries(Object.entries(files).filter(([p]) => !locks.some((g) => g === p || matchesGlob(p, g))))
    if (step.action !== 'empty') write(allowed)
    data = { status: 'done', summary: `Implemented the feature (attempt ${nth}).` }
    break
  }
  case 'review':
    data = step.action === 'fail_review'
      ? { pass: false, summary: 'Missing a test for the edge case.', issues: [{ file: 'src/billing/feature.ts', line: 1, severity: 'blocker', text: 'No test for n = 0' }] }
      : /\[fake:notes\]/.test(prompt)
        ? { pass: true, summary: 'Matches the spec; two small things left.', issues: [
          { file: 'src/billing/feature.ts', line: 2, severity: 'minor', text: 'helper(n) is not checked for negative n' },
          { file: 'src/billing/feature.test.ts', line: 3, severity: 'minor', text: 'Only one case is tested' },
        ] }
        : { pass: true, summary: 'Matches the spec.', issues: [] }
    break
  case 'step':
    if (step.writeFiles) write(step.writeFiles)
    data = step.action === 'fail_review'
      ? { pass: false, summary: 'Found a hardcoded key.', issues: [{ file: 'src/billing/feature.ts', line: 1, severity: 'blocker', text: 'Move the key out' }] }
      : { pass: true, summary: 'Nothing to fix.', issues: [] }
    break
  case 'overview': {
    const files = [...prompt.matchAll(/^- (\S+) \(/gm)].map((m) => m[1])
    data = { overall: 'Retries failed charges and adds tests.', boringSummary: `updated ${files.length} files`,
      files: files.map((path) => ({ path, summary: `changes ${path.split('/').pop()}`, risky: /types\/payment/.test(path), reason: /types\/payment/.test(path) ? 'changes a public payment type' : '',
        why: `The change needs ${path.split('/').pop()} to retry a failed charge.`, points: newFilePoints(path) })) }
    break
  }
  case 'notes': {
    const files = prompt.split(/^File /m).slice(1)
    if (!schemaText.includes('"skipped"')) {
      data = { notes: [{ title: 'Does one thing', text: 'It has no other effect.', evidence: quote(files[0]), unsure: false }] }
      break
    }
    // The first change is obvious when there are more, the second is explained with proof, the others are a guess.
    const answer = files.map((f) => ({ file: f.split(':\n')[0], blocks: f.split(/^\[(?=B\d+\])/m).slice(1).map((b) => ({ id: b.split(']')[0], code: b })) }))
    data = {
      notes: answer.flatMap(({ file, blocks }) => {
        const [first, ...rest] = blocks.length > 1 ? blocks.slice(1) : blocks
        return [{ file, blocks: [first.id], title: 'Tries a failed charge again', text: 'A 502 used to fail the order. Now it is tried up to three times.\n\nExample: the provider restarts, and the second try goes through.', evidence: quote(first.code), unsure: false },
          ...(rest.length ? [{ file, blocks: rest.map((b) => b.id), title: 'Gives up after the last try', text: 'The buyer sees the error.', evidence: 'not in the code', unsure: false }] : [])]
      }),
      skipped: answer.filter((a) => a.blocks.length > 1).map((a) => ({ file: a.file, blocks: [a.blocks[0].id] })),
    }
    break
  }
  case 'scope':
    data = { files: [...prompt.matchAll(/^File (\S+) \(/gm)].map((m) => ({ path: m[1], asked: !/types\/payment/.test(m[1]),
      reason: /types\/payment/.test(m[1]) ? 'Adds a field to the payment type; no prompt asked for that.' : 'P1: the retry it asked for.' })) }
    break
  case 'why':
    text = 'This file holds the wait between two tries. Without it, a charge would be tried again at once.'
    break
  // Asked to fix something it changes a file, asked for a page it draws one, otherwise it just talks.
  case 'discuss': {
    const said = prompt.replace(/\n\nAttached images: .*$/, '').split('\n\n').at(-1)!
    if (step.writeFiles || /\bfix\b/i.test(said)) write(step.writeFiles ?? { 'src/billing/feature.ts': `export const attempts = ${nth}\n` })
    text = step.text ?? (/\bwebsite\b/i.test(said) ? `Here it is.\n\n\`\`\`html\n${SITE}\n\`\`\`` : /\bpage\b/i.test(said) ? `Here it is.\n\n\`\`\`html\n${PAGE}\n\`\`\`\n\nThe wait doubles each time.`
      : /\bmake a task\b/i.test(said) ? 'Here is a draft.\n\n````tigermilk-task\nCap the retry wait\n\nNever wait more than 8 s.\n````'
      : /\bfix\b/i.test(said) ? 'Fixed in `src/billing/feature.ts`.'
      : resume ? 'Yes, that works too.' : 'It **retries** up to 3 times.\n\n| Try | Wait |\n| --- | --- |\n| 1 | 1 s |\n| 2 | 2 s |')
    stream(text)
    break
  }
  case 'draft':
    data = { title: 'Retry failed charges', body: 'Retry a failed charge up to 3 times.\n\n- wait 1 s, 2 s, 4 s' }
    break
  case 'ask':
    text = resume ? 'Follow-up: yes, see `src/billing/charge.ts:12`.' : 'It **retries** up to 3 times.\n\n- see `src/billing/retry.ts:5`'
    break
}
if (step.output !== undefined) data = step.output
if (data !== undefined) text = JSON.stringify(data)
out({ type: 'assistant', message: { model: 'fake', content: [{ type: 'text', text }], usage: { input_tokens: 100, cache_read_input_tokens: 7900, output_tokens: 1 } }, session_id: session })
out({ type: 'result', subtype: 'success', is_error: false, result: text, structured_output: data, session_id: session,
  usage: { input_tokens: 100, output_tokens: 50 }, ...usageOf(session, subagents.length) })
if (step.action === 'linger') {
  const child = spawn('sleep', ['600'], { stdio: ['ignore', 'inherit', 'inherit'] })
  writeFileSync(join(dir, 'linger.pid'), `${process.pid} ${child.pid}`)
  setInterval(() => {}, 1000)
}
