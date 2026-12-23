// Git host behind one interface (SPEC §10). The REST client talks to api.github.com, or to the
// local fake used by tests (TIGERMILK_GITHUB_API). The token comes from GITHUB_TOKEN or the welcome page and is only sent
// in request headers.
import { env } from './env.ts'
import { HttpError } from '../repos/repos.ts'
import type { GithubRepo, MergeMethod } from '../../shared/types.ts'

export interface PullInfo {
  number: number
  title: string
  body: string
  url: string
  baseRef: string
  headRef: string
  headSha: string
  state: 'open' | 'closed'
  merged: boolean
}

export interface GitHost {
  getPull(slug: string, number: number): Promise<PullInfo>
  findOpenPull(slug: string, head: string): Promise<PullInfo | null>
  createPull(slug: string, input: { title: string; body: string; head: string; base: string }): Promise<PullInfo>
  mergePull(slug: string, number: number, method: MergeMethod): Promise<void>
  getRepo(slug: string): Promise<{ slug: string; cloneUrl: string; defaultBranch: string }>
  /** Repositories the token can reach, most recently pushed first. */
  listRepos(): Promise<GithubRepo[]>
  /** Throws when GitHub refuses the token. */
  checkToken(token: string): Promise<void>
}

function toPull(p: any): PullInfo {
  return {
    number: p.number, title: p.title ?? '', body: p.body ?? '', url: p.html_url,
    baseRef: p.base?.ref, headRef: p.head?.ref, headSha: p.head?.sha,
    state: p.state === 'closed' ? 'closed' : 'open', merged: !!(p.merged || p.merged_at),
  }
}

export function restHost(api = env.github.api, currentToken = () => env.github.token): GitHost {
  async function call(method: string, path: string, body?: unknown, token = currentToken()) {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'tigermilk',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    const data = text ? JSON.parse(text) : null
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? ' (check the GitHub token)' : ''
      throw new HttpError(res.status === 404 ? 404 : 502, `GitHub ${method} ${path}: ${res.status} ${data?.message ?? text}${hint}`)
    }
    return data
  }
  return {
    async getPull(slug, n) {
      return toPull(await call('GET', `/repos/${slug}/pulls/${n}`))
    },
    async findOpenPull(slug, head) {
      const owner = slug.split('/')[0]
      const list = await call('GET', `/repos/${slug}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`)
      return Array.isArray(list) && list[0] ? toPull(list[0]) : null
    },
    async createPull(slug, input) {
      return toPull(await call('POST', `/repos/${slug}/pulls`, input))
    },
    async mergePull(slug, n, method) {
      await call('PUT', `/repos/${slug}/pulls/${n}/merge`, { merge_method: method })
    },
    async getRepo(slug) {
      const r = await call('GET', `/repos/${slug}`)
      return { slug: r.full_name, cloneUrl: r.clone_url, defaultBranch: r.default_branch }
    },
    async listRepos() {
      const list = await call('GET', '/user/repos?sort=pushed&per_page=100')
      return (list as any[]).map((r) => ({ slug: r.full_name, private: !!r.private }))
    },
    async checkToken(token) {
      await call('GET', '/user', undefined, token)
    },
  }
}

export const host: GitHost = restHost()
