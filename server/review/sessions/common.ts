// Types and small helpers shared by the session log readers.
import type { AgentName, AgentPrompt, FileAsk } from '../../../shared/types.ts'

export interface SessionEdit {
  /** As the agent wrote it: absolute, or relative to the session's folder. */
  file: string
  added: string[]
  removed: string[]
  /** The agent deleted the whole file. */
  deleted?: boolean
  /** The log has only the new text, not what it replaced (Copilot's edit parts): removed lines can't be matched. */
  noRemoved?: boolean
  /** Made in another clone of the repository under review (readSessions checked that with git). */
  clone?: boolean
  /** Index into the session's prompts, or -1 before the first one. */
  prompt: number
  at?: string
}

export interface Session {
  agent: AgentName
  id: string
  cwd: string
  prompts: { text: string; at: string }[]
  edits: SessionEdit[]
}

/** One changed file of the review, as the matcher needs it. */
export interface DiffFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  /** Change blocks: an edited file's B1, B2, …, or one block with all of a new or deleted file. */
  blocks: { id: string; added: string[]; removed: string[] }[]
}

export interface Attribution {
  prompts: AgentPrompt[]
  files: Map<string, FileAsk>
}

export const MAX_FILE = 64 * 1024 * 1024

export const MAX_FILES = 2000

export const MAX_PROMPT = 4000

/** A change counts as the agent's when at least this share of its lines came from one of its edits. */
export const MATCH = 0.5

/** A line that says something: blank lines and lone brackets match anything, so they don't count. */
export const significant = (line: string) => /[\p{L}\p{N}]/u.test(line)

export const norm = (line: string) => line.trim()

export const lines = (s: string) => s.split('\n').map(norm)

/** Lines of `next` that aren't in `prev`, and the other way round. */
export function lineDiff(prev: string, next: string): { added: string[]; removed: string[] } {
  const a = lines(prev)
  const b = lines(next)
  const inA = new Set(a)
  const inB = new Set(b)
  return { added: b.filter((l) => !inA.has(l) && significant(l)), removed: a.filter((l) => !inB.has(l) && significant(l)) }
}

export function parseJsonl(text: string): any[] {
  const out: any[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch { /* a line cut off while the agent was writing it */ }
  }
  return out
}

/** Every string inside a JSON value. */
export function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') {
    out.push(v)
    // Function call arguments are JSON inside a string.
    if (/^\s*[[{]/.test(v)) try { strings(JSON.parse(v), out) } catch { /* not JSON */ }
  } else if (Array.isArray(v)) for (const x of v) strings(x, out)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out)
  return out
}

/** A path with forward slashes and no trailing slash. */
export const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/$/, '')
