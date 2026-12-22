// The end of a task: its review opens, then its pull request, then the merge.
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import * as review from '../review/review.ts'
import * as preview from './preview.ts'
import { env } from '../shared/env.ts'
import { notify } from '../shared/events.ts'
import { HttpError } from '../repos/repos.ts'
import { host } from '../shared/github.ts'
import { spec } from './spec.ts'
import { type TaskRow, toTask, taskRow, expect, patchTask, setState, addApproval, exclusive } from './store.ts'
import type { FactoryConfig, Task } from '../../shared/types.ts'

/** The code is ready: open its review, or the pull request if nobody has to look. */
export async function toReview(id: number, cfg: FactoryConfig) {
  const t = taskRow(id)
  const repo = repos.byId(t.repo_id)
  const rv = await review.openReview({ repo: repo.path, base: t.base, head: t.branch!, taskId: t.id })
  // Classes the human picked on the spec win in the review too.
  for (const item of spec(t.id)?.touchMap ?? []) {
    if (item.classSource === 'human' && rv.files.some((f) => f.path === item.path)) await review.setFile(rv.key, { path: item.path, override: item.class })
  }
  setState(t.id, 'awaiting_review', { review_key: rv.key, attempts: 0 })
  if (cfg.gates.code_review === 'off') {
    try {
      await openPullRequest(t.id)
      addApproval(t.id, 'code_review', 'approved', 'gate off')
    } catch (e) {
      // The checks passed: don't redo them. The human can open the review and approve to try the PR again.
      patchTask(t.id, { error: `Opening the PR failed: ${(e as Error).message}` })
      notify('PR failed', `#${t.id} ${t.title}: ${(e as Error).message}`, t.id)
    }
  } else notify('Ready for review', `#${t.id} ${t.title}`, t.id)
}

export async function openPullRequest(id: number) {
  const r = taskRow(id)
  const repo = repos.byId(r.repo_id)
  const cfg = await repos.config(repo.path)
  if (cfg.git.host === 'github' && repo.github) {
    await git.push(repo.path, r.branch!, env.github.token)
    const s = spec(id)
    const body = [
      s ? `## Goal\n${s.goal}\n\n## Acceptance criteria\n${s.criteria.map((c) => `- [x] ${c}`).join('\n')}` : r.body,
      `\nOpened by Factory (task #${id}) after human review.`,
    ].join('\n')
    const pr = (await host.findOpenPull(repo.github, r.branch!)) ??
      (await host.createPull(repo.github, { title: r.title, body, head: r.branch!, base: r.base.replace(/^origin\//, '') }))
    setState(id, 'ready_to_merge', { pr_number: pr.number, pr_url: pr.url })
    notify('Pull request ready', `#${id} ${r.title}: ${pr.url}`, id)
  } else {
    setState(id, 'ready_to_merge')
    notify('Ready to merge', `#${id} ${r.title} (local branch ${r.branch})`, id)
  }
}

export function merge(id: number, input: { force?: boolean } = {}): Promise<Task> {
  return exclusive(id, () => mergeNow(id, input))
}

async function mergeNow(id: number, input: { force?: boolean }): Promise<Task> {
  const r = expect(id, ['ready_to_merge'])
  const repo = repos.byId(r.repo_id)
  if (r.pr_number && repo.github) {
    await host.mergePull(repo.github, r.pr_number)
  } else if (!(await git.isAncestor(repo.path, r.branch!, r.base))) {
    // Local repo without a host: merge into base only when base is checked out and clean, like a human would.
    const current = (await git.git(repo.path, ['symbolic-ref', '--short', 'HEAD']).catch(() => '')).trim()
    const dirty = (await git.status(repo.path)).split('\n').some((l) => l && !l.startsWith('??'))
    if (current !== r.base || dirty) {
      if (!input.force) throw new HttpError(409, `merge it yourself: git -C ${repo.path} checkout ${r.base} && git merge --no-ff ${r.branch} (base must be checked out and clean for Factory to merge)`)
    } else {
      try {
        await git.git(repo.path, ['-c', 'user.name=Factory', '-c', 'user.email=factory@localhost', 'merge', '--no-ff', '-m', `Merge ${r.branch}: ${r.title}`, r.branch!])
      } catch (e) {
        // Leave the human's checkout as it was, not half-merged.
        await git.git(repo.path, ['merge', '--abort']).catch(() => {})
        throw new HttpError(409, `merge failed (conflicts?), nothing changed: ${(e as Error).message}`)
      }
    }
  }
  addApproval(id, 'merge', 'approved', input.force ? 'merged by hand' : undefined)
  await finish(id)
  return toTask(taskRow(id))
}

async function finish(id: number) {
  const r = taskRow(id)
  await preview.stopTask(id)
  if (r.worktree) await git.removeWorktree(repos.byId(r.repo_id).path, r.worktree)
  setState(id, 'done', { worktree: null, limit_until: null })
  notify('Merged', `#${id} ${r.title}`, id)
}

/** Notice PRs merged on GitHub. */
export async function pollMerged() {
  for (const r of db.all<TaskRow>("SELECT * FROM tasks WHERE state = 'ready_to_merge' AND pr_number IS NOT NULL")) {
    const repo = repos.byId(r.repo_id)
    if (!repo.github) continue
    try {
      const pr = await host.getPull(repo.github, r.pr_number!)
      if (pr.merged) {
        addApproval(r.id, 'merge', 'approved', 'merged on GitHub')
        await finish(r.id)
      } else if (pr.state === 'closed') {
        setState(r.id, 'failed', { error: `PR #${r.pr_number} was closed on GitHub without merging. Retry runs the checks again and opens a new PR after review.` })
        notify('PR closed', `#${r.id} ${r.title}: PR #${r.pr_number} closed without merging`, r.id)
      }
    } catch (e) {
      console.warn(`[task] could not check PR #${r.pr_number}:`, (e as Error).message)
    }
  }
}
