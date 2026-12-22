// A task's own copy of the code: make it, record the agents' commits in it, and undo changes to locked paths.
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import { env } from '../shared/env.ts'
import { lockedPaths, isLocked } from './spec.ts'
import { type TaskRow, runRow, patchTask, log } from './store.ts'
import type { FactoryConfig } from '../../shared/types.ts'

/** One worktree per task (SPEC §4), made when the first Build starts. */
export async function ensureWorktree(t: TaskRow, repoPath: string, cfg: FactoryConfig): Promise<string> {
  if (t.worktree && existsSync(t.worktree)) return t.worktree
  const slug = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  const branch = t.branch ?? `${cfg.git.branch_prefix}${t.id}-${slug}`
  const dir = resolve(env.worktreeDir, `task-${t.id}`)
  mkdirSync(env.worktreeDir, { recursive: true })
  if (existsSync(dir)) await git.removeWorktree(repoPath, dir)
  await git.addWorktree(repoPath, dir, branch, t.base)
  patchTask(t.id, { branch, worktree: dir })
  return dir
}

/** Remember which commits the agents made: the review matches them to what the human asked (asked.ts). */
export function committed(runId: number, sha: string) {
  const r = runRow(runId)
  db.run('INSERT OR IGNORE INTO task_commits (sha, task_id, agent, at) VALUES (?, ?, ?, ?)', sha, r.task_id, r.agent, db.now())
  log(runId, 'status', `Committed ${sha.slice(0, 10)}`)
}

/** Undo changes to the paths the human locked. Returns those paths. */
export async function revertLocked(runId: number, t: TaskRow): Promise<string[]> {
  const locks = lockedPaths(t.id)
  if (!locks.length) return []
  const hits = (await git.worktreeChanges(t.worktree!, t.base)).map((c) => c.path).filter((p) => isLocked(p, locks))
  if (hits.length) {
    await git.restorePaths(t.worktree!, t.base, hits)
    log(runId, 'locked', hits.join('\n'))
  }
  return hits
}
