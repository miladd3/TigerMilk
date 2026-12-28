// The words TigerMilk sends to an agent, and those it writes in commits and pull requests, are Markdown files in
// server/prompts. A repo replaces
// one by having a file with the same name in .tigermilk/prompts (server/prompts/README.md says how).
// What is fixed is the answer format: code reads the answers.
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import type { TigerMilkConfig } from '../../shared/types.ts'

interface Def {
  /** The file has two parts, the agent's role and the message, with a line `---` between them. */
  role?: true
  /** Names that must be in the text: without them the agent would not get what it works on. */
  needs: string[]
  /** Names that may be in the text. */
  may?: string[]
}

export const PROMPTS = {
  // the pipeline
  spec: { role: true, needs: ['task', 'draft', 'feedback'], may: ['talk', 'page_rules'] },
  'spec-change': { needs: ['draft'] },
  'spec-page-html': { needs: [] },
  'spec-page-md': { needs: [] },
  'spec-chat': { needs: [] },
  implement: { role: true, needs: ['spec', 'feedback'], may: ['page', 'checks'] },
  'ai-review': { role: true, needs: ['spec', 'diff'] },
  step: { role: true, needs: ['instructions', 'diff'], may: ['name', 'spec', 'may_edit'] },
  'resume-limit': { needs: [] },
  'resume-message': { needs: [] },
  'resume-changes': { needs: [] },
  // the review page
  overview: { needs: ['files', 'diff'], may: ['intent'] },
  notes: { needs: ['diffs'], may: ['intent'] },
  behaviors: { needs: ['diff'], may: ['intent'] },
  why: { needs: ['diff'], may: ['file', 'verb', 'intent', 'files'] },
  scope: { needs: ['asked', 'files'], may: ['spec'] },
  ask: { role: true, needs: ['question'], may: ['subject', 'about', 'intent', 'diff', 'file', 'symbol', 'where', 'code', 'callers', 'callees'] },
  // discussions
  discussion: { needs: [] },
  'discussion-continue': { needs: [] },
  'subagent-when': { needs: [] },
  subagent: { needs: [] },
  'discussion-pr': { needs: ['discussion'], may: ['files'] },
  'discussion-task': { needs: ['discussion'], may: ['files', 'base'] },
  // what TigerMilk writes itself
  commit: { needs: ['title'], may: ['summary', 'id'] },
  'pull-request': { needs: [], may: ['about', 'title', 'id'] },
  'pull-request-discussion': { needs: [], may: ['about', 'title'] },
} satisfies Record<string, Def>

/** Prompts of earlier versions. A repo may still have its own copy: it does nothing, and it is no mistake. */
const RETIRED = ['labels', 'flow', 'discussion-message']

export type PromptId = keyof typeof PROMPTS
const isPrompt = (id: string): id is PromptId => Object.hasOwn(PROMPTS, id)

const DIR = join(import.meta.dirname, '../prompts')
export const DEFAULTS = Object.fromEntries(Object.keys(PROMPTS).map((id) => [id, readFileSync(join(DIR, `${id}.md`), 'utf8')])) as Record<PromptId, string>

/** The texts of a repo that differ from the defaults, and the instructions of its own steps by step name. */
export interface PromptSet {
  own: Partial<Record<PromptId, string>>
  steps: Record<string, string>
  /** The files named under `instructions` in tigermilk.yaml. */
  instructions?: string
}

const SPLIT = /^---[ \t]*$/m

export function check(id: PromptId, text: string): string[] {
  const def: Def = PROMPTS[id]
  if (!text.trim()) return ['the file is empty']
  const problems: string[] = []
  if (def.role && !SPLIT.test(text)) problems.push('a line with only --- must separate the role from the message')
  const known = [...def.needs, ...(def.may ?? [])]
  const message = def.role && SPLIT.test(text) ? text.slice(text.search(SPLIT)) : text
  for (const n of def.needs) if (!message.includes(`{{${n}}}`)) problems.push(`{{${n}}} is missing`)
  for (const n of new Set([...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))) {
    if (!known.includes(n)) problems.push(`{{${n}}} is not a name this prompt knows${known.length ? ` (${known.join(', ')})` : ''}`)
  }
  return problems
}

/** A file of the repo; undefined if there is none. A link must not lead out of the repo. */
function repoFile(repoPath: string, path: string): string | undefined {
  try {
    const real = realpathSync(join(repoPath, path))
    if (!real.startsWith(realpathSync(repoPath) + sep)) return undefined
    return readFileSync(real, 'utf8').replaceAll('\r\n', '\n')
  } catch {
    return undefined
  }
}

/** The folder with a repo's own prompts. `.factory` is the name from before the app was called TigerMilk. */
function ownPrompts(repoPath: string): { dir: string; files: string[] } {
  for (const dir of ['.tigermilk/prompts', '.factory/prompts']) {
    try {
      return { dir, files: readdirSync(join(repoPath, dir)) }
    } catch { /* not there */ }
  }
  return { dir: '.tigermilk/prompts', files: [] }
}

/**
 * The repo's prompts, from its main checkout like tigermilk.yaml, never from a task's worktree: an agent can't
 * change the instructions of its own task. A file with problems is not used.
 */
export function read(repoPath: string, cfg?: Pick<TigerMilkConfig, 'steps' | 'instructions'>): { set: PromptSet; problems: string[] } {
  const set: PromptSet = { own: {}, steps: {} }
  const problems: string[] = []
  const { dir, files } = ownPrompts(repoPath)
  for (const f of files.sort()) {
    if (f.startsWith('.') || f === 'README.md') continue
    const path = `${dir}/${f}`
    const id = f.replace(/\.md$/, '')
    if (f.endsWith('.md') && RETIRED.includes(id)) continue
    if (!f.endsWith('.md') || !isPrompt(id)) {
      problems.push(`${path}: there is no prompt with this name (${Object.keys(PROMPTS).join(', ')})`)
      continue
    }
    const text = repoFile(repoPath, path)
    const bad = text === undefined ? ['can\'t be read'] : check(id, text)
    if (bad.length) problems.push(...bad.map((b) => `${path}: ${b}`))
    else set.own[id] = text
  }
  const instructions: string[] = []
  for (const path of cfg?.instructions ?? []) {
    const text = repoFile(repoPath, path)
    if (text === undefined) problems.push(`instructions: ${path} does not exist`)
    else if (text.trim()) instructions.push(`${path}:\n${text.trim()}`)
  }
  if (instructions.length) set.instructions = instructions.join('\n\n')
  for (const s of cfg?.steps ?? []) {
    if (!s.prompt) continue
    const text = repoFile(repoPath, s.prompt)
    if (text?.trim()) set.steps[s.name] = text.trim()
    else problems.push(`steps.${s.name}: ${s.prompt} ${text === undefined ? 'does not exist' : 'is empty'}`)
  }
  return { set, problems }
}

/**
 * Put values into a text. A line that holds only a name without a value goes away. Values are put in once,
 * as they are: a {{name}} inside a diff stays what it is.
 */
export function render(text: string, values: Record<string, string>): string {
  return text.split('\n')
    .filter((l) => {
      const name = l.trim().match(/^\{\{(\w+)\}\}$/)?.[1]
      return !name || !!values[name]
    })
    .join('\n').replace(/\n{3,}/g, '\n\n').trim()
    .replace(/\{\{(\w+)\}\}/g, (all, name: string) => values[name] ?? all)
}

export function fill(set: PromptSet, id: PromptId, values: Record<string, string> = {}): { system?: string; prompt: string } {
  const text = set.own[id] ?? DEFAULTS[id]
  const at = (PROMPTS[id] as Def).role ? text.match(SPLIT) : null
  if (!at) return { prompt: render(text, values) }
  return { system: withInstructions(set, render(text.slice(0, at.index), values)), prompt: render(text.slice(at.index! + at[0].length), values) }
}

/** The role of an agent, with the repo's own instructions. */
export const withInstructions = (set: PromptSet, role: string) =>
  set.instructions ? `${role}\n\nThe owner's instructions for this repository:\n\n${set.instructions}` : role

/** A prompt that is one piece of text: a role, a note, or a part of another prompt. */
export const text = (set: PromptSet, id: PromptId, values: Record<string, string> = {}) => fill(set, id, values).prompt
