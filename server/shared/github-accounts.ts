// The GitHub accounts TigerMilk may use, and which one goes with which repository. An account is a token: the one in
// GITHUB_TOKEN, and those saved from the welcome page. One person can need several: private and work, or one
// fine-grained token per organization. Tokens are only sent in request headers, never shown or logged.
import { createHash } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import * as db from './db.ts'
import { env } from './env.ts'
import { HttpError } from '../repos/repos.ts'
import type { GithubAccount } from '../../shared/types.ts'

const all = () => [...new Set([env.github.envToken, ...env.github.saved].filter((t) => t !== undefined))]
const idOf = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 12)
export const connected = () => all().length > 0

export async function request(method: string, path: string, token?: string, body?: unknown, timeoutMs = 60_000): Promise<any> {
  const res = await fetch(`${env.github.api}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'tigermilk',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) {
    const denied = [401, 403, 404].includes(res.status)
    const hint = denied && res.status !== 404 ? ' (check the GitHub token)' : ''
    const e = new HttpError(res.status === 404 ? 404 : 502, `GitHub ${method} ${path}: ${res.status} ${data?.message ?? text}${hint}`)
    throw denied ? Object.assign(e, { denied }) : e
  }
  return data
}

// ---------------------------------------------------------------- the accounts

/** Whose token it is. A failure is not kept: GitHub may just be out of reach. */
const logins = new Map<string, string>()
async function loginOf(token: string): Promise<string> {
  if (!logins.has(token)) logins.set(token, (await request('GET', '/user', token, undefined, 8000)).login)
  return logins.get(token)!
}

export const list = (): Promise<GithubAccount[]> => Promise.all(all().map(async (token) => {
  const account = { id: idOf(token), fromEnv: token === env.github.envToken }
  try {
    return { ...account, login: await loginOf(token) }
  } catch (e) {
    return { ...account, error: (e as { denied?: true }).denied ? 'GitHub refuses this token. It may have expired.' : 'GitHub did not answer.' }
  }
}))

/** Checked with GitHub first, then kept in a file only TigerMilk's user can read: not in the database or logs. */
export async function add(input: unknown) {
  const token = typeof input === 'string' ? input.trim() : ''
  if (!/^[\w-]{10,255}$/.test(token)) throw new HttpError(400, 'That does not look like a GitHub token.')
  await loginOf(token)
  if (!all().includes(token)) save([...env.github.saved, token])
}

export async function remove(id: string) {
  if (env.github.envToken && idOf(env.github.envToken) === id) throw new HttpError(409, 'This token comes from GITHUB_TOKEN; remove it there.')
  if (!env.github.saved.some((t) => idOf(t) === id)) throw new HttpError(404, 'no such GitHub account')
  save(env.github.saved.filter((t) => idOf(t) !== id))
}

/** One token per line. A file from before there could be several has one line. */
function save(tokens: string[]) {
  rmSync(env.github.tokenFile, { force: true })
  if (tokens.length) writeFileSync(env.github.tokenFile, tokens.join('\n'), { mode: 0o600 })
  env.github.saved = tokens
  worked.clear()
}

// ---------------------------------------------------------------- the account for a repository

/** The token that worked last, per repository. */
const worked = new Map<string, string>()

/** The tokens to try for owner/name, best first: what the repository's settings say, what worked, the owner's own. */
async function candidates(slug: string): Promise<string[]> {
  const tokens = all()
  if (tokens.length < 2) return tokens
  const known = await Promise.all(tokens.map(async (token) => ({ token, login: await loginOf(token).catch(() => undefined) })))
  const chosen = db.get<{ login: string }>('SELECT github_login AS login FROM repos WHERE github = ? COLLATE NOCASE AND github_login IS NOT NULL', slug)?.login
  const own = known.filter((k) => k.login === chosen)
  const owner = slug.split('/')[0].toLowerCase()
  const rank = (k: { token: string; login?: string }) => (worked.get(slug.toLowerCase()) === k.token ? 0 : k.login?.toLowerCase() === owner ? 1 : 2)
  return (chosen && own.length ? own : known).sort((a, b) => rank(a) - rank(b)).map((k) => k.token)
}

/** git says it in words. */
const GIT_DENIED = /error: 40[134]\b|Authentication failed|could not read Username|Repository not found|Permission to \S+ denied|Write access to repository not granted/i
const denied = (e: unknown) => (e as { denied?: true }).denied || GIT_DENIED.test((e as Error).message)

/**
 * Do something on GitHub with the account that may. An account that is refused did nothing there, so the next one is
 * tried. GitHub doesn't say beforehand what a fine-grained token may do.
 */
export async function withToken<T>(slug: string, act: (token?: string) => Promise<T>): Promise<T> {
  const tokens: (string | undefined)[] = await candidates(slug)
  if (!tokens.length) tokens.push(undefined)
  let first: unknown
  for (const token of tokens) {
    try {
      const result = await act(token)
      if (token) worked.set(slug.toLowerCase(), token)
      return result
    } catch (e) {
      if (!denied(e)) throw e
      first ??= e
    }
  }
  throw first
}

/** Ask every account, for what isn't about one repository. Fails only when all of them do. */
export async function withEach<T>(act: (token: string) => Promise<T[]>): Promise<T[]> {
  const answers = await Promise.allSettled(all().map(act))
  const failed = answers.find((a) => a.status === 'rejected')
  if (failed && !answers.some((a) => a.status === 'fulfilled')) throw failed.reason
  return answers.flatMap((a) => (a.status === 'fulfilled' ? a.value : []))
}
