// The separate copies of a repository that agents work in, under env.worktreeDir.
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as git from './git.ts'
import { env } from './env.ts'

/** Make the copy called `name` on its own branch. A leftover copy with that name goes first. */
export async function makeWorktree(repoPath: string, name: string, branch: string, base: string): Promise<string> {
  const dir = resolve(env.worktreeDir, name)
  mkdirSync(env.worktreeDir, { recursive: true })
  await git.removeWorktree(repoPath, dir)
  await git.addWorktree(repoPath, dir, branch, base)
  return dir
}

/** Throw away what a command left behind. Everything worth keeping was committed before it ran. */
export async function dropLeftovers(dir: string) {
  await git.git(dir, ['reset', '-q', '--hard'])
  await git.git(dir, ['clean', '-fdq'])
}
