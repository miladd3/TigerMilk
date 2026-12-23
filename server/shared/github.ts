// Git host behind one interface (SPEC §10). The REST client talks to api.github.com, or to the
// local fake used by tests (TIGERMILK_GITHUB_API).
import { request, withEach, withToken } from './github-accounts.ts'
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
  /** Repositories the accounts can reach, most recently pushed first. */
  listRepos(): Promise<GithubRepo[]>
}

function toPull(p: any): PullInfo {
  return {
    number: p.number, title: p.title ?? '', body: p.body ?? '', url: p.html_url,
    baseRef: p.base?.ref, headRef: p.head?.ref, headSha: p.head?.sha,
    state: p.state === 'closed' ? 'closed' : 'open', merged: !!(p.merged || p.merged_at),
  }
}

/** A request about one repository, with an account that may do it. */
const call = (method: string, slug: string, path = '', body?: unknown) => withToken(slug, (token) => request(method, `/repos/${slug}${path}`, token, body))

export const host: GitHost = {
  async getPull(slug, n) {
    return toPull(await call('GET', slug, `/pulls/${n}`))
  },
  async findOpenPull(slug, head) {
    const owner = slug.split('/')[0]
    const list = await call('GET', slug, `/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`)
    return Array.isArray(list) && list[0] ? toPull(list[0]) : null
  },
  async createPull(slug, input) {
    return toPull(await call('POST', slug, '/pulls', input))
  },
  async mergePull(slug, n, method) {
    await call('PUT', slug, `/pulls/${n}/merge`, { merge_method: method })
  },
  async getRepo(slug) {
    const r = await call('GET', slug)
    return { slug: r.full_name, cloneUrl: r.clone_url, defaultBranch: r.default_branch }
  },
  async listRepos() {
    const list = await withEach<any>((token) => request('GET', '/user/repos?sort=pushed&per_page=100', token))
    const bySlug = new Map(list.sort((a, b) => String(b.pushed_at).localeCompare(String(a.pushed_at))).map((r) => [r.full_name, { slug: r.full_name, private: !!r.private }]))
    return [...bySlug.values()]
  },
}
