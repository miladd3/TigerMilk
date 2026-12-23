// Thin wrapper around the git CLI. The only module that runs `git`.
import { execFile, spawn } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileStatus, RemovedBlock } from '../../shared/types.ts'

export class GitError extends Error {
  status = 400
}

export function git(repo: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git', ['-C', repo, ...args],
      { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...opts.env } },
      (err, stdout, stderr) => {
        if (err) reject(new GitError(`git ${args[0]} failed: ${(stderr || err.message).trim()}`))
        else resolve(stdout)
      },
    )
    if (opts.input !== undefined) child.stdin?.end(opts.input)
  })
}

export async function isRepo(path: string): Promise<boolean> {
  try {
    await git(path, ['rev-parse', '--git-dir'])
    return true
  } catch {
    return false
  }
}

export async function topLevel(path: string): Promise<string> {
  return (await git(path, ['rev-parse', '--show-toplevel'])).trim()
}

export async function resolveSha(repo: string, ref: string): Promise<string> {
  return (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim()
}

export async function tryResolve(repo: string, ref: string): Promise<string | null> {
  try {
    return await resolveSha(repo, ref)
  } catch {
    return null
  }
}

export async function mergeBase(repo: string, a: string, b: string): Promise<string> {
  return (await git(repo, ['merge-base', a, b])).trim()
}

export async function isAncestor(repo: string, a: string, b: string): Promise<boolean> {
  try {
    await git(repo, ['merge-base', '--is-ancestor', a, b])
    return true
  } catch {
    return false
  }
}

export async function listBranches(repo: string): Promise<string[]> {
  const out = await git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'])
  return out.split('\n').filter((b) => b && !b.endsWith('/HEAD'))
}

export async function defaultBranch(repo: string): Promise<string> {
  const branches = await listBranches(repo)
  for (const b of ['main', 'master', 'origin/main', 'origin/master']) if (branches.includes(b)) return b
  try {
    return (await git(repo, ['symbolic-ref', '--short', 'HEAD'])).trim()
  } catch {
    return branches[0] ?? 'HEAD'
  }
}

export async function remoteUrl(repo: string, remote = 'origin'): Promise<string | null> {
  try {
    return (await git(repo, ['remote', 'get-url', remote])).trim()
  } catch {
    return null
  }
}

export async function commits(repo: string, from: string, to: string) {
  const out = await git(repo, ['log', '--format=%H%x1f%s%x1f%b%x1e', `${from}..${to}`])
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, subject, body] = r.split('\x1f')
      return { sha, subject, body: (body ?? '').trim() }
    })
}

export interface NameStatus {
  path: string
  oldPath?: string
  status: FileStatus
}

export async function changedFiles(repo: string, from: string, to: string): Promise<NameStatus[]> {
  const parts = (await git(repo, ['diff', '--name-status', '-M', '-z', from, to])).split('\0')
  const files: NameStatus[] = []
  for (let i = 0; i < parts.length - 1; ) {
    const code = parts[i++]
    if (code.startsWith('R')) {
      const oldPath = parts[i++]
      files.push({ path: parts[i++], oldPath, status: 'renamed' })
    } else {
      const status: FileStatus = code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified'
      files.push({ path: parts[i++], status })
    }
  }
  return files
}

export async function fileAt(repo: string, sha: string, path: string): Promise<string | null> {
  try {
    return await git(repo, ['show', `${sha}:${path}`])
  } catch {
    return null
  }
}

export async function unifiedDiff(repo: string, from: string, to: string, context = 3): Promise<string> {
  return git(repo, ['-c', 'core.quotepath=false', 'diff', '-M', `-U${context}`, from, to])
}

/** The lines one commit added and removed, as a diff without context or rename detection. */
export async function commitDiff(repo: string, sha: string): Promise<string> {
  return git(repo, ['-c', 'core.quotepath=false', 'diff', '--no-renames', '-U0', `${sha}^`, sha])
}

/** Added line numbers (in the new file) and removed blocks, from a zero-context diff.
 *  `text`: diff it as text even if `.gitattributes` says `-diff` (generated files often do). */
export async function lineChanges(repo: string, from: string, to: string, path: string, oldPath?: string, text = false) {
  const paths = oldPath ? [oldPath, path] : [path]
  const out = await git(repo, ['diff', '-M', '-U0', ...(text ? ['--text'] : []), from, to, '--', ...paths])
  const addedLines: number[] = []
  const removed: RemovedBlock[] = []
  let newLine = 0
  let block: RemovedBlock | null = null
  for (const line of out.split('\n')) {
    const h = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/)
    if (h) {
      const start = Number(h[1])
      const count = h[2] === undefined ? 1 : Number(h[2])
      newLine = start
      block = { beforeLine: count === 0 ? start + 1 : start, lines: [] }
      removed.push(block)
      continue
    }
    if (!block) continue
    // File headers only come before a file's first hunk, so "--- x" in here is a removed line "-- x".
    if (line.startsWith('diff --git ')) block = null
    else if (line.startsWith('-')) block.lines.push(line.slice(1))
    else if (line.startsWith('+')) addedLines.push(newLine++)
  }
  return { addedLines, removed: removed.filter((b) => b.lines.length > 0) }
}

/** Paths that `.gitattributes` at commit `sha` marks `linguist-generated` (build output, bundles, lockfiles). */
export async function generatedPaths(repo: string, sha: string, paths: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  if (!paths.length) return found
  const input = `${paths.join('\0')}\0`
  const args = ['-z', '--stdin', 'linguist-generated']
  // --source reads .gitattributes from the commit (git 2.40+); older git falls back to the main checkout.
  const out = await git(repo, ['check-attr', `--source=${sha}`, ...args], { input })
    .catch(() => git(repo, ['check-attr', ...args], { input }))
    .catch(() => '')
  const parts = out.split('\0')
  for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i + 2] === 'set' || parts[i + 2] === 'true') found.add(parts[i])
  return found
}

/** When a commit was made (ms). */
export async function commitTime(repo: string, sha: string): Promise<number> {
  return Number((await git(repo, ['show', '-s', '--format=%ct', sha])).trim()) * 1000
}

/** The commits with no parent that `rev` grows from: the same in every clone of a repository. */
export async function rootCommits(repo: string, rev = 'HEAD'): Promise<string[]> {
  try {
    return (await git(repo, ['rev-list', '--max-parents=0', rev])).split('\n').map((l) => l.trim()).filter(Boolean)
  } catch {
    return []
  }
}

export async function listTree(repo: string, sha: string): Promise<string[]> {
  return (await git(repo, ['ls-tree', '-r', '--name-only', sha])).split('\n').filter(Boolean)
}

/** Read many files at one commit with a single `git cat-file --batch`. */
export function readMany(repo: string, sha: string, paths: string[]): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const proc = spawn('git', ['-C', repo, 'cat-file', '--batch'])
    const chunks: Buffer[] = []
    proc.stdout.on('data', (c: Buffer) => chunks.push(c))
    proc.on('error', reject)
    proc.on('close', () => {
      const buf = Buffer.concat(chunks)
      const result = new Map<string, string>()
      let pos = 0
      for (const p of paths) {
        const nl = buf.indexOf(10, pos)
        if (nl < 0) break
        const header = buf.subarray(pos, nl).toString()
        pos = nl + 1
        const m = header.match(/^\S+ (\w+) (\d+)$/)
        if (!m) continue // "missing"
        const size = Number(m[2])
        if (m[1] === 'blob') result.set(p, buf.subarray(pos, pos + size).toString('utf8'))
        pos += size + 1
      }
      resolve(result)
    })
    proc.stdin.end(paths.map((p) => `${sha}:${p}`).join('\n') + '\n')
  })
}

// ---------------------------------------------------------------- worktrees and commits (M2)

export async function addWorktree(repo: string, dir: string, branch: string, startPoint: string) {
  const exists = await tryResolve(repo, `refs/heads/${branch}`)
  if (exists) await git(repo, ['worktree', 'add', dir, branch])
  else await git(repo, ['worktree', 'add', '-b', branch, dir, startPoint])
}

/** Detached, read-only-by-convention checkout of one commit (for agents answering review questions). */
export async function addDetachedWorktree(repo: string, dir: string, sha: string) {
  await git(repo, ['worktree', 'add', '--detach', dir, sha])
}

export async function removeWorktree(repo: string, dir: string) {
  try {
    await git(repo, ['worktree', 'remove', '--force', dir])
  } catch {
    await git(repo, ['worktree', 'prune']).catch(() => {})
  }
}

export async function status(dir: string): Promise<string> {
  return git(dir, ['status', '--porcelain'])
}

/** Commit everything in a worktree. Returns the new head sha, or null when nothing changed. */
export async function commitAll(dir: string, message: string): Promise<string | null> {
  if (!(await status(dir)).trim()) return null
  await git(dir, ['add', '-A'])
  await git(dir, ['-c', 'user.name=TigerMilk', '-c', 'user.email=tigermilk@localhost', 'commit', '-q', '-F', '-'], { input: message })
  return resolveSha(dir, 'HEAD')
}

/** Commit only one path in the main repo (tigermilk.yaml editor). */
/** Returns false when the file had nothing to commit. */
export async function commitPath(repo: string, path: string, message: string): Promise<boolean> {
  await git(repo, ['add', '--', path])
  if (!(await git(repo, ['diff', '--cached', '--name-only', '--', path])).trim()) return false
  await git(repo, ['-c', 'user.name=TigerMilk', '-c', 'user.email=tigermilk@localhost', 'commit', '-q', '-m', message, '--', path])
  return true
}

export async function deleteBranch(repo: string, branch: string) {
  await git(repo, ['branch', '-D', branch]).catch(() => {})
}

export async function pathStatus(repo: string, path: string): Promise<string> {
  const out = (await git(repo, ['status', '--porcelain', '--', path])).trim()
  return out ? out.slice(0, 2).trim().replace('??', '?') : ''
}

/**
 * Push a branch. For https remotes the token goes in a one-off header for this command only;
 * it is never written to git config or disk.
 */
export async function push(repo: string, branch: string, token?: string) {
  await git(repo, ['push', '--force-with-lease', 'origin', `${branch}:${branch}`], { env: await tokenEnv(repo, token) })
}

/**
 * For https remotes: the token as a one-off git config entry passed through the environment, so it is
 * not on the command line (visible in `ps`), not in error messages, and never written to git config.
 */
async function tokenEnv(repo: string, token?: string): Promise<NodeJS.ProcessEnv | undefined> {
  return urlTokenEnv(await remoteUrl(repo), token)
}

function urlTokenEnv(url: string | null, token?: string): NodeJS.ProcessEnv | undefined {
  if (!token || !url?.startsWith('https://')) return undefined
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
  return {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: `http.${new URL(url).origin}/.extraheader`, GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basic}`,
  }
}

/** Fetch a PR head into a local ref. */
export async function fetchPull(repo: string, number: number, token?: string): Promise<string> {
  const ref = `refs/tigermilk/pr/${number}`
  await git(repo, ['fetch', '--quiet', 'origin', `+refs/pull/${number}/head:${ref}`], { env: await tokenEnv(repo, token) })
  return ref
}

export async function clone(url: string, dir: string, token?: string) {
  await git('.', ['clone', '--quiet', '--', url, dir], { env: urlTokenEnv(url, token) })
}

export async function fetchBranch(repo: string, branch: string, token?: string) {
  await git(repo, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { env: await tokenEnv(repo, token) }).catch(() => {})
}

// ---------------------------------------------------------------- task worktree changes (live file list, locked paths)

/** Files a worktree changed against where it forked from `base`: committed, staged, unstaged and untracked. */
export async function worktreeChanges(dir: string, base: string): Promise<{ path: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number }[]> {
  const fork = await mergeBase(dir, base, 'HEAD').catch(() => base)
  const out = new Map<string, { path: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number }>()
  const names = (await git(dir, ['diff', '--name-status', '--no-renames', '-z', fork])).split('\0')
  for (let i = 0; i + 1 < names.length; i += 2) {
    const code = names[i]
    out.set(names[i + 1], { path: names[i + 1], status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified', additions: 0, deletions: 0 })
  }
  for (const line of (await git(dir, ['diff', '--numstat', '--no-renames', fork])).split('\n')) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
    const c = m && out.get(m[3])
    if (c) Object.assign(c, { additions: Number(m[1]) || 0, deletions: Number(m[2]) || 0 })
  }
  for (const p of (await git(dir, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean)) {
    const text = await readFile(join(dir, p), 'utf8').catch(() => '')
    out.set(p, { path: p, status: 'added', additions: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0, deletions: 0 })
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path))
}

/** Put paths back the way they were where the worktree forked from `base` (deleting ones that didn't exist). */
export async function restorePaths(dir: string, base: string, paths: string[]) {
  const fork = await mergeBase(dir, base, 'HEAD').catch(() => base)
  for (const p of paths) {
    if ((await git(dir, ['ls-tree', '--name-only', fork, '--', p])).trim()) {
      await git(dir, ['checkout', fork, '--', p])
    } else {
      await git(dir, ['rm', '-q', '-f', '--cached', '--ignore-unmatch', '--', p])
      await rm(join(dir, p), { force: true })
    }
  }
}
