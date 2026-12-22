// Registered repositories and their factory.yaml.
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import * as db from './db.ts'
import * as git from './git.ts'
import * as prompts from './prompts.ts'
import { DEFAULT_YAML, applyConfig, parseConfig, validate } from './config.ts'
import type { ConfigDoc, FactoryConfig, Repo } from '../shared/types.ts'

interface RepoRow { id: number; path: string; name: string; github: string | null; default_branch: string }
const toRepo = (r: RepoRow): Repo => ({ id: r.id, path: r.path, name: r.name, github: r.github, defaultBranch: r.default_branch })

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

export function update(id: number, patch: { github?: string | null; defaultBranch?: string }): Repo {
  const r = byId(id)
  if (patch.github !== undefined) {
    const g = patch.github?.trim() || null
    if (g && !/^[\w.-]+\/[\w.-]+$/.test(g)) throw new HttpError(400, 'github must look like owner/name')
    db.run('UPDATE repos SET github = ? WHERE id = ?', g, r.id)
  }
  if (patch.defaultBranch) db.run('UPDATE repos SET default_branch = ? WHERE id = ?', patch.defaultBranch, r.id)
  return byId(id)
}

// ---------------------------------------------------------------- factory.yaml

/** The repo's config: working tree file, else the committed file at HEAD, else defaults. */
export async function readConfig(repoPath: string): Promise<ConfigDoc> {
  let text: string | null = null
  let source: ConfigDoc['source'] = 'default'
  try {
    text = await readFile(join(repoPath, 'factory.yaml'), 'utf8')
    source = 'worktree'
  } catch {
    text = await git.fileAt(repoPath, 'HEAD', 'factory.yaml')
    if (text !== null) source = 'head'
  }
  const { config, problems } = parseConfig(text)
  let gitStatus = 'missing'
  if (source !== 'default') gitStatus = await git.pathStatus(repoPath, 'factory.yaml').catch(() => '')
  return { text: text ?? DEFAULT_YAML, config, source, problems: [...problems, ...prompts.read(repoPath, config.steps).problems], gitStatus }
}

export async function config(repoPath: string): Promise<FactoryConfig> {
  return (await readConfig(repoPath)).config
}

/**
 * Save factory.yaml from the editor: either raw YAML text or a config object from the form.
 * Invalid input is rejected with the list of problems; nothing is written.
 */
export async function saveConfig(repoId: number, input: { text?: string; config?: FactoryConfig; commit?: boolean }): Promise<ConfigDoc> {
  const repo = byId(repoId)
  let text: string
  if (typeof input.text === 'string') {
    text = input.text
  } else if (input.config && typeof input.config === 'object') {
    const check = validate(toYamlShape(input.config))
    if (check.problems.length) throw new HttpError(400, check.problems.join('\n'))
    text = applyConfig((await readConfig(repo.path)).text, check.config)
  } else throw new HttpError(400, 'send text or config')
  const { problems } = parseConfig(text)
  if (problems.length) throw new HttpError(400, problems.join('\n'))
  await writeFile(join(repo.path, 'factory.yaml'), text.endsWith('\n') ? text : text + '\n')
  // Nothing to commit (unchanged file) is fine, not an error.
  if (input.commit) await git.commitPath(repo.path, 'factory.yaml', 'factory: update factory.yaml')
  return readConfig(repo.path)
}

/** The FactoryConfig object in the shape validate() reads from YAML. */
function toYamlShape(c: FactoryConfig): unknown {
  const agent = (k: 'default' | 'spec' | 'implement' | 'review') => (c.models?.[k] ? { use: c.agents?.[k], model: c.models[k] } : c.agents?.[k])
  return {
    ...c,
    agents: { default: agent('default'), spec: agent('spec'), implement: agent('implement'), review: agent('review'), fast_model: c.models?.fast },
    limits: { ...c.limits, reserve_for_review: `${c.limits?.reserve_for_review}%` },
    importance: [
      ...(c.importance?.rules ?? []),
      { default: c.importance?.default },
      { ai_flags: c.importance?.ai_flags },
    ],
  }
}
