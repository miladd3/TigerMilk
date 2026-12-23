// Connecting a fresh server from the browser: see if the claude CLI is signed in, save a GitHub token, clone repositories.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, sep } from 'node:path'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import { env } from '../shared/env.ts'
import { host } from '../shared/github.ts'
import { providers } from '../agents/index.ts'
import { HttpError } from '../repos/repos.ts'
import type { Connections, GithubRepo, Repo } from '../../shared/types.ts'

export async function status(): Promise<Connections> {
  const claude = await providers.claude.available(true)
  return { claude, claudeLogin: claude ? undefined : claudeLogin(), github: !!env.github.token, githubFromEnv: env.github.fromEnv }
}

/** How to sign in on the server, in Claude Code's own program. TigerMilk never takes part in it: Anthropic doesn't let
 *  other apps offer a Claude sign-in, or pass its codes along (SPEC §8.3). */
function claudeLogin(): string {
  // Docker names a container's host after its id. Its folder and service have other names on servers from before TigerMilk.
  if (env.install === 'docker') return `sudo docker exec -it ${/^[0-9a-f]{12}$/.test(hostname()) ? hostname() : 'tigermilk-tigermilk-1'} claude auth login`
  // A native install has the full path here: it isn't in every shell's PATH.
  return `${env.claudeBin} auth login`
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
