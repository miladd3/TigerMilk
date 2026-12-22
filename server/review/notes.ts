// What the AI wrote about a review's files, as saved in the cache and read back: why each file changed, the notes on
// its edits, and the check against the prompts. Keys change with the code they describe, so a new commit only
// redoes the files it touched.
import * as db from '../shared/db.ts'
import { createHash } from 'node:crypto'
import { blockId, blocksHash, checkNotes, checkPoints, cleanNotes, parseBlocks, type CodeBlock, type RawNote } from './blocks.ts'
import type { Attribution } from './sessions/index.ts'
import type { FileAsk, FileNotes } from '../../shared/types.ts'

export interface Overview {
  overall: string
  boringSummary: string
  files: { path: string; summary: string; risky: boolean; reason: string; why?: string; points?: unknown }[]
}
export interface NotesAnswer { notes: unknown; skipped: unknown }
export interface ScopeAnswer { files: { path: string; asked: boolean; reason: string }[] }
interface SavedNotes { notes: RawNote[]; skipped: string[] }

/** The part of a review that notes are about. */
export interface Explained {
  key: string
  ref: { repo: string }
  /** Each file's part of the diff, without generated files. */
  diffs: Map<string, string>
  /** The change blocks of each edited (modified or renamed) file. */
  blocks: Map<string, CodeBlock[]>
  asked: Attribution
}

export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

// ---------------------------------------------------------------- answer formats

const STR = { type: 'string' }
const BOOL = { type: 'boolean' }
const object = (properties: Record<string, object>) => ({ type: 'object', required: Object.keys(properties), properties })
const list = (items: object) => ({ type: 'array', items })
const EXPLAINED = { title: STR, text: STR, evidence: STR, unsure: BOOL }

export const OVERVIEW_SCHEMA = object({ overall: STR, boringSummary: STR,
  files: list(object({ path: STR, summary: STR, risky: BOOL, reason: STR, why: STR, points: list(object(EXPLAINED)) })) })
export const NOTES_SCHEMA = object({ notes: list(object({ file: STR, blocks: list(STR), ...EXPLAINED })), skipped: list(object({ file: STR, blocks: list(STR) })) })
export const BEHAVIORS_SCHEMA = object({ notes: list(object(EXPLAINED)) })
export const SCOPE_SCHEMA = object({ files: list(object({ path: STR, asked: BOOL, reason: STR })) })

// ---------------------------------------------------------------- cache

/** Set once a review's notes pass ran, so what the AI left out isn't asked again on every start. */
export const notedKey = (key: string) => `noted:${key}`
export const whyKey = (key: string, path: string) => `why:${key}:${path}`
/** Changes with the prompts too. */
export const scopeKey = (r: Explained) => `scope:${r.key}:${hash(JSON.stringify(r.asked.prompts.map((p) => p.text)))}`

function notesKey(r: Explained, path: string): string {
  const blocks = r.blocks.get(path)
  // The same edit in another repository (a version bump, say) can have another reason.
  const file = `${hash(r.ref.repo)}:${path}`
  return blocks ? `notes:${file}:${blocksHash(blocks)}` : `points:${file}:${hash(r.diffs.get(path) ?? '')}`
}

/** A file's notes (or, for a new file, its key behaviors), checked against the code. */
export function fileNotes(r: Explained, path: string): FileNotes | undefined {
  const saved = db.cacheGet<SavedNotes>(notesKey(r, path))
  if (!saved) return undefined
  const blocks = r.blocks.get(path)
  if (!blocks) return { notes: checkPoints(saved.notes, parseBlocks(r.diffs.get(path) ?? '').flatMap((b) => b.added).join('\n')), skipped: [] }
  const notes = checkNotes(saved.notes, blocks)
  const known = new Set(blocks.map((b) => b.id))
  return { notes, skipped: [...new Set(saved.skipped)].filter((id) => known.has(id) && !notes.some((n) => n.blocks.includes(id))) }
}

/** Keep the notes on `paths`. A file the AI said nothing about stays unexplained, so the page can offer to ask again. */
export function saveNotes(r: Explained, answer: NotesAnswer, paths: string[]) {
  const all = cleanNotes(answer.notes)
  const left = Array.isArray(answer.skipped) ? answer.skipped.filter((s) => s && Array.isArray(s.blocks)) : []
  for (const path of paths) {
    const notes = all.filter((n) => n.file === path)
    const skipped = left.filter((s) => s.file === path).flatMap((s) => s.blocks.map((b: unknown) => blockId(String(b))))
    if (notes.length || skipped.length) db.cacheSet(notesKey(r, path), { notes, skipped } satisfies SavedNotes)
  }
}

/** The key behaviors of a new file. None is an answer too: it has no logic worth telling. */
export function saveBehaviors(r: Explained, path: string, raw: unknown) {
  db.cacheSet(notesKey(r, path), { notes: cleanNotes(raw), skipped: [] } satisfies SavedNotes)
}

/** A file's link to the prompts, with the AI's check when it ran. */
export function fileAsk(r: Explained, path: string, scope?: ScopeAnswer): FileAsk | undefined {
  const a = r.asked.files.get(path)
  const s = scope?.files.find((x) => x.path === path)
  return a && s ? { ...a, scope: { asked: s.asked, reason: s.reason } } : a
}

/** What the human asked, for a prompt; empty when it isn't known. */
export function askedText(a: Attribution): string {
  return a.prompts.filter((p) => p.files > 0).map((p) => `${p.id}: ${p.text.slice(0, 1500).replace(/\n/g, '\n    ')}`).join('\n')
}

/** Code in a prompt, fenced so that fences inside it don't end it. */
export function fence(code: string): string {
  const ticks = '`'.repeat(Math.max(3, ...(code.match(/`{3,}/g) ?? []).map((m) => m.length + 1)))
  return `${ticks}\n${code}\n${ticks}`
}
