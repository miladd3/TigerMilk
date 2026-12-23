// Test helpers: throwaway git repos, a real server process wired to the fake CLIs, polling.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Step } from './fakes/fake-claude.ts'

export const ROOT = resolve(import.meta.dirname, '..')

export function tmp(prefix = 'tigermilk-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()

/** The demo "shop" repo: main + tigermilk/retry-charges. */
export function makeShop(dir = join(tmp(), 'shop')): string {
  execFileSync('bash', [join(ROOT, 'scripts/make-demo.sh'), dir], { stdio: 'ignore' })
  return dir
}

/** A Claude Code session in `claudeDir` where `asked` made it write these files as they are on `branch`. */
export function writeSession(claudeDir: string, repo: string, branch: string, asked: string, files: string[]) {
  const at = new Date().toISOString()
  const line = (type: 'user' | 'assistant', content: unknown) => JSON.stringify({ type, cwd: repo, sessionId: 's1', timestamp: at, message: { role: type, content } })
  const lines = [line('user', asked), ...files.flatMap((file, i) => [
    line('assistant', [{ type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: join(repo, file), content: git(repo, 'show', `${branch}:${file}`) } }]),
    line('user', [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'ok' }]),
  ])]
  writeFiles(join(claudeDir, 'projects', repo.replace(/\W/g, '-')), { 's1.jsonl': lines.join('\n') })
}

/** A small repo with the given files on main. */
export function makeRepo(files: Record<string, string>, dir = join(tmp(), 'repo')): string {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  writeFiles(dir, files)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

export function writeFiles(dir: string, files: Record<string, string>) {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), c)
  }
}

/** A bare "origin" for a repo, as GitHub would hold it. */
export function addOrigin(repo: string): string {
  const bare = join(tmp('tigermilk-origin-'), 'origin.git')
  execFileSync('git', ['clone', '-q', '--bare', repo, bare])
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'fetch', '-q', 'origin')
  return bare
}

export interface TestServer {
  url: string
  agentDir: string
  dataDir: string
  proc: ChildProcess
  output: () => string
  api<T = any>(method: string, path: string, body?: unknown): Promise<T>
  /** Like api, but returns status and body instead of throwing. */
  raw(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>
  script(steps: Step[]): void
  control(c: { utilization?: number }): void
  calls(): any[]
  stop(): Promise<void>
}

export async function startServer(env: Record<string, string | undefined> = {}): Promise<TestServer> {
  const dataDir = tmp('tigermilk-data-')
  const agentDir = join(dataDir, 'agent')
  mkdirSync(agentDir, { recursive: true })
  const proc = spawn(process.execPath, [join(ROOT, 'server/main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: '0', // a free port, so servers of parallel test files never collide
      HOST: '127.0.0.1',
      TIGERMILK_DATA_DIR: dataDir,
      TIGERMILK_CLAUDE_BIN: join(ROOT, 'test/fakes/fake-claude.ts'),
      TIGERMILK_CODEX_BIN: join(ROOT, 'test/fakes/fake-codex.ts'),
      FAKE_AGENT_DIR: agentDir,
      // No session logs of the machine's own agents in the tests.
      CLAUDE_CONFIG_DIR: join(dataDir, 'claude'),
      CODEX_HOME: join(dataDir, 'codex'),
      COPILOT_HOME: join(dataDir, 'copilot'),
      TIGERMILK_VSCODE_USER: join(dataDir, 'vscode'),
      TIGERMILK_RETRY_BASE_MS: '50',
      TIGERMILK_LIMIT_BACKOFF_MS: '300',
      TIGERMILK_NOTIFY_URL: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  proc.stdout!.on('data', (c) => (out += c))
  proc.stderr!.on('data', (c) => (out += c))
  const port = await waitFor(() => /tigermilk on http:\S+:(\d+)\s/.exec(out)?.[1], 15_000, () => `server did not start:\n${out}`)
  const url = `http://127.0.0.1:${port}`

  const raw = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }
  return {
    url, agentDir, dataDir, proc, output: () => out, raw,
    async api(method, path, body) {
      const r = await raw(method, path, body)
      if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status}: ${r.body?.error}`)
      return r.body
    },
    script: (steps) => writeFileSync(join(agentDir, 'script.json'), JSON.stringify(steps)),
    control: (c) => writeFileSync(join(agentDir, 'control.json'), JSON.stringify(c)),
    calls: () => {
      const f = join(agentDir, 'calls.jsonl')
      return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
    },
    stop: () => new Promise((r) => {
      if (proc.exitCode !== null) return r()
      proc.on('exit', () => r())
      proc.kill()
    }),
  }
}

type Truthy<T> = Exclude<T, false | 0 | '' | null | undefined>

export async function waitFor<T>(fn: () => T | Promise<T>, timeoutMs = 10_000, message?: () => string): Promise<Truthy<T>> {
  const end = Date.now() + timeoutMs
  let last: unknown
  while (Date.now() < end) {
    try {
      const v = await fn()
      if (v) return v as Truthy<T>
    } catch (e) {
      last = e
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(message?.() ?? `timed out${last ? `: ${(last as Error).message}` : ''}`)
}
