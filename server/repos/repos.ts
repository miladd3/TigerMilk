// Registered repositories and their tigermilk.yaml.
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import * as prompts from '../shared/prompts.ts'
import { DEFAULT_YAML, parseConfig } from './config.ts'
import { configFile } from './names.ts'
import type { ConfigDoc, TigerMilkConfig, Repo } from '../../shared/types.ts'

interface RepoRow { id: number; path: string; name: string; github: string | null; github_login: string | null; default_branch: string }
const toRepo = (r: RepoRow): Repo => ({ id: r.id, path: r.path, name: r.name, github: r.github, githubLogin: r.github_login, defaultBranch: r.default_branch })

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** "owner/name" from a GitHub remote URL (https or ssh). */
export function githubSlug(url: string | null): string | null {
  if (!url) return null
  const m = url.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/)
  return m ? `${m[1]}/${m[2]}` : null
}

export function list(): Repo[] {
  return db.all<RepoRow>('SELECT * FROM repos ORDER BY name').map(toRepo)
}

export function byId(id: number): Repo {
  const r = db.get<RepoRow>('SELECT * FROM repos WHERE id = ?', id)
  if (!r) throw new HttpError(404, `repo ${id} not found`)
  return toRepo(r)
}

export function byPath(path: string): Repo | undefined {
  const r = db.get<RepoRow>('SELECT * FROM repos WHERE path = ?', resolve(path))
  return r ? toRepo(r) : undefined
}

export async function add(input: { path: string; github?: string | null }): Promise<Repo> {
  if (typeof input.path !== 'string' || !input.path.trim()) throw new HttpError(400, 'path is required')
  const abs = resolve(input.path.trim())
  if (!(await git.isRepo(abs))) throw new HttpError(400, `not a git repository: ${abs}`)
  const top = await git.topLevel(abs)
  const existing = byPath(top)
  if (existing) return existing
  const github = input.github?.trim() || githubSlug(await git.remoteUrl(top))
  if (github && !/^[\w.-]+\/[\w.-]+$/.test(github)) throw new HttpError(400, 'github must look like owner/name')
  const id = db.run(
    'INSERT INTO repos (path, name, github, default_branch, created_at) VALUES (?, ?, ?, ?, ?)',
    top, basename(top), github, await git.defaultBranch(top), db.now(),
  )
  return byId(id)
}

export function update(id: number, patch: { github?: string | null; githubLogin?: string | null; defaultBranch?: string }): Repo {
  const r = byId(id)
  if (patch.github !== undefined) {
    const g = patch.github?.trim() || null
    if (g && !/^[\w.-]+\/[\w.-]+$/.test(g)) throw new HttpError(400, 'github must look like owner/name')
    db.run('UPDATE repos SET github = ? WHERE id = ?', g, r.id)
  }
  if (patch.githubLogin !== undefined) db.run('UPDATE repos SET github_login = ? WHERE id = ?', patch.githubLogin?.trim() || null, r.id)
  if (patch.defaultBranch) db.run('UPDATE repos SET default_branch = ? WHERE id = ?', patch.defaultBranch, r.id)
  return byId(id)
}

// ---------------------------------------------------------------- tigermilk.yaml

/** The repo's config: working tree file, else the committed file at HEAD, else defaults. */
export async function readConfig(repoPath: string): Promise<ConfigDoc> {
  let text: string | null = null
  let source: ConfigDoc['source'] = 'default'
  const file = await configFile(repoPath)
  try {
    text = await readFile(join(repoPath, file), 'utf8')
    source = 'worktree'
  } catch {
    text = await git.fileAt(repoPath, 'HEAD', file)
    if (text !== null) source = 'head'
  }
  const { config, problems } = parseConfig(text)
  let gitStatus = 'missing'
  if (source !== 'default') gitStatus = await git.pathStatus(repoPath, file).catch(() => '')
  return { file, text: text ?? DEFAULT_YAML, config, source, problems: [...problems, ...prompts.read(repoPath, config).problems], gitStatus }
}

export async function config(repoPath: string): Promise<TigerMilkConfig> {
  return (await readConfig(repoPath)).config
}

/**
 * Save tigermilk.yaml from the editor. Invalid input is rejected with the list of problems; nothing is written.
 */
export async function saveConfig(repoId: number, input: { text?: string; commit?: boolean }): Promise<ConfigDoc> {
  const repo = byId(repoId)
  if (typeof input.text !== 'string') throw new HttpError(400, 'send the text of tigermilk.yaml')
  const text = input.text
  const { problems } = parseConfig(text)
  if (problems.length) throw new HttpError(400, problems.join('\n'))
  const file = await configFile(repo.path)
  await writeFile(join(repo.path, file), text.endsWith('\n') ? text : text + '\n')
  // Nothing to commit (unchanged file) is fine, not an error.
  if (input.commit) await git.commitPath(repo.path, file, `tigermilk: update ${file}`)
  return readConfig(repo.path)
}
