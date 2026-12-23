// Pull requests that TigerMilk opens, for tasks and for discussions.
import * as git from './git.ts'
import * as repos from '../repos/repos.ts'
import { host, type PullInfo } from './github.ts'
import { withToken } from './github-accounts.ts'
import type { Repo } from '../../shared/types.ts'

/** Push the branch and open its pull request, or return the one that is open already. */
export async function pushAndOpenPull(repo: Repo, p: { branch: string; base: string; title: string; body: string }): Promise<PullInfo> {
  await withToken(repo.github!, (token) => git.push(repo.path, p.branch, token))
  return (await host.findOpenPull(repo.github!, p.branch)) ??
    (await host.createPull(repo.github!, { title: p.title, body: p.body, head: p.branch, base: p.base.replace(/^origin\//, '') }))
}

/** Look on GitHub whether a pull request was merged or closed there. Never throws: the next look tries again. */
export async function checkPull(repoId: number, number: number, on: { merged: () => unknown; closed: () => unknown }) {
  const repo = repos.byId(repoId)
  if (!repo.github) return
  try {
    const pr = await host.getPull(repo.github, number)
    if (pr.merged) await on.merged()
    else if (pr.state === 'closed') await on.closed()
  } catch (e) {
    console.warn(`[pull] could not check PR #${number}:`, (e as Error).message)
  }
}
