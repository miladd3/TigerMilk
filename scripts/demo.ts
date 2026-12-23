// `npm run demo`: TigerMilk with an example change to review. Needs no agent and no account: what the AI would say
// was written in advance (demo-agent.ts). Everything lives in data/demo, and each start begins fresh.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
// Not the usual port, so it runs next to a real TigerMilk.
const url = `http://127.0.0.1:${(process.env.PORT ??= '4318')}`
const STATE = resolve(process.env.TIGERMILK_DEMO_DIR ?? join(ROOT, 'data/demo', process.env.PORT))
const SHOP = join(STATE, 'shop')
const BRANCH = 'tigermilk/retry-charges'
const PROMPT = 'Retry a charge when the payment provider is down'

if (await fetch(url).catch(() => undefined)) {
  console.error(`Something already runs on ${url}, maybe this demo. Stop it, or use another port: PORT=4400 npm run demo`)
  process.exit(1)
}

rmSync(STATE, { recursive: true, force: true })
execFileSync('bash', [join(ROOT, 'scripts/make-demo.sh'), SHOP], { stdio: 'ignore' })
writeSession()

// Your own settings, accounts and session logs stay out of it.
for (const k of Object.keys(process.env)) if (/^(TIGERMILK_|FACTORY_|GITHUB_TOKEN$|GH_TOKEN$)/.test(k)) delete process.env[k]
Object.assign(process.env, {
  HOST: '127.0.0.1',
  TIGERMILK_DATA_DIR: join(STATE, 'data'),
  TIGERMILK_CLAUDE_BIN: join(ROOT, 'scripts/demo-agent.ts'),
  TIGERMILK_CODEX_BIN: join(STATE, 'no-codex'),
  CLAUDE_CONFIG_DIR: join(STATE, 'claude'),
  CODEX_HOME: join(STATE, 'codex'),
  COPILOT_HOME: join(STATE, 'copilot'),
  TIGERMILK_VSCODE_USER: join(STATE, 'vscode'),
})
await import('../server/main.ts')

await post('/api/repos', { path: SHOP })
await post('/api/reviews', { repo: SHOP, base: 'main', head: BRANCH })
console.log(`
The demo is ready. Open this review:

  ${url}/review?${new URLSearchParams({ repo: SHOP, base: 'main', head: BRANCH })}

An agent was asked: "${PROMPT}".
No AI runs here: the explanations and answers were written in advance. Press Ctrl+C to stop.
`)

/** The log Claude Code would have left: the prompt, and the files it made the agent write. */
function writeSession() {
  const git = (...args: string[]) => execFileSync('git', ['-C', SHOP, ...args], { encoding: 'utf8' })
  const line = (type: 'user' | 'assistant', content: unknown) =>
    JSON.stringify({ type, cwd: SHOP, sessionId: 'demo', timestamp: new Date().toISOString(), message: { role: type, content } })
  const files = git('diff', '--name-only', 'main', BRANCH).trim().split('\n')
  const dir = join(STATE, 'claude/projects', SHOP.replace(/\W/g, '-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'demo.jsonl'), [line('user', PROMPT), ...files.map((file, i) =>
    line('assistant', [{ type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: join(SHOP, file), content: git('show', `${BRANCH}:${file}`).trimEnd() } }]),
  )].join('\n'))
}

/** The server may still be starting: try for a few seconds. */
async function post(path: string, body: unknown) {
  for (let tries = 0; ; tries++) {
    const res = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .catch((e) => { if (tries > 50) throw e })
    if (res?.ok) return
    if (res) throw new Error(`${path}: ${await res.text()}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
