// Connecting a fresh server from the browser: sign the claude CLI in, save a GitHub token, clone repositories.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import { env } from '../shared/env.ts'
import { safeEnv } from '../shared/childenv.ts'
import { host } from '../shared/github.ts'
import { providers } from '../agents/index.ts'
import { HttpError } from '../repos/repos.ts'
import type { Connections, GithubRepo, Repo } from '../../shared/types.ts'

export async function status(): Promise<Connections> {
  return { claude: await providers.claude.available(true), github: !!env.github.token, githubFromEnv: env.github.fromEnv }
}

// ---------------------------------------------------------------- claude sign-in
// `claude auth login` prints a link, then waits for the code that page shows. The CLI keeps its own login;
// TigerMilk only passes the code along.

interface Login { proc: ChildProcess; out: string; err: string; done: boolean }
let current: Login | undefined

const until = async (check: () => unknown, ms: number) => {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
}

export async function claudeStart(): Promise<{ url: string }> {
  current?.proc.kill()
  const proc = spawn(env.claudeBin, ['auth', 'login'], { env: safeEnv({ BROWSER: 'true' }), timeout: 15 * 60_000 })
  const l: Login = (current = { proc, out: '', err: '', done: false })
  proc.stdout.on('data', (c) => (l.out += c))
  proc.stderr.on('data', (c) => (l.err += c))
  proc.stdin.on('error', () => {})
  proc.on('error', (e) => { l.err += e.message; l.done = true })
  proc.on('close', () => (l.done = true))
  const url = () => l.out.match(/https:\/\/\S+(?=\s)/)?.[0]
  await until(() => url() || l.done, 20_000)
  if (!url()) {
    proc.kill()
    throw new HttpError(502, `Claude sign-in did not start. ${l.err.trim().slice(0, 300)}`.trim())
  }
  return { url: url()! }
}

export async function claudeFinish(code: unknown): Promise<Connections> {
  const l = current
  if (!l || l.done) throw new HttpError(409, 'This sign-in has expired. Start again.')
  if (typeof code !== 'string' || !code.trim() || /[\r\n]/.test(code.trim())) throw new HttpError(400, 'Paste the code from the Claude page.')
  l.err = ''
  l.proc.stdin!.write(code.trim() + '\n')
  await until(() => l.done || l.err.includes('\n'), 45_000)
  const s = await status()
  if (!s.claude) throw new HttpError(400, l.err.trim().slice(0, 300) || 'Claude did not accept that code. Start again.')
  l.proc.kill()
  return s
}

// ---------------------------------------------------------------- GitHub

/** Checked with GitHub first, then kept in a file only TigerMilk's user can read: not in the database or logs. */
export async function saveGithub(token: unknown): Promise<Connections> {
  if (env.github.fromEnv) throw new HttpError(409, 'The GitHub token comes from GITHUB_TOKEN; change it there.')
  if (typeof token !== 'string' || !/^[\w-]{10,255}$/.test(token.trim())) throw new HttpError(400, 'That does not look like a GitHub token.')
  await host.checkToken(token.trim())
  rmSync(env.github.tokenFile, { force: true })
  writeFileSync(env.github.tokenFile, token.trim(), { mode: 0o600 })
  env.github.token = token.trim()
  return status()
}

export const githubRepos = (): Promise<GithubRepo[]> => host.listRepos()

const cloning = new Map<string, Promise<Repo>>()

/** Clone owner/name into TigerMilk's own folder and register it. */
export async function clone(input: unknown): Promise<Repo> {
  const slug = String(input ?? '').trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '')
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || slug.split('/').some((p) => /^\.+$/.test(p))) throw new HttpError(400, 'Write the repository as owner/name.')
  const key = slug.toLowerCase()
  const running = cloning.get(key) ?? cloneNow(slug).finally(() => cloning.delete(key))
  cloning.set(key, running)
  return running
}

async function cloneNow(slug: string): Promise<Repo> {
  const info = await host.getRepo(slug)
  const dir = join(env.reposDir, ...info.slug.split('/'))
  if (!existsSync(dir)) {
    mkdirSync(env.reposDir, { recursive: true })
    const part = `${dir}.part`
    rmSync(part, { recursive: true, force: true })
    await git.clone(info.cloneUrl, part, env.github.token)
    renameSync(part, dir)
  }
  const repo = await repos.add({ path: dir, github: info.slug })
  return repos.update(repo.id, { defaultBranch: info.defaultBranch })
}

/** Nobody runs `git pull` in clones TigerMilk made, so a new task brings its base up to date first. */
export async function refresh(repo: Repo, base: string) {
  if (!repo.path.startsWith(env.reposDir + sep)) return
  try {
    await git.fetchBranch(repo.path, base, env.github.token)
    const current = (await git.git(repo.path, ['symbolic-ref', '--short', 'HEAD'])).trim()
    if (current === base) await git.git(repo.path, ['merge', '-q', '--ff-only', `origin/${base}`])
  } catch (e) {
    console.warn(`[repos] could not update ${repo.name}:`, (e as Error).message)
  }
}
