// Change blocks and the notes that explain them. Pure functions: diff text and AI answers in, checked notes out.
// A block is one unbroken run of added and/or removed lines. Blocks are numbered per file: B1, B2, …
import { createHash } from 'node:crypto'
import type { Block, Note } from '../../shared/types.ts'

/** A block with its code, which stays on the server. */
export interface CodeBlock extends Block { added: string[]; removed: string[] }

/** A note as the AI writes it, before it's checked against the code. */
export interface RawNote { blocks: string[]; title: string; text: string; evidence: string; unsure: boolean }

/** Calls `onLine` for every line of the diff; `startsRun` on the first line of each run of changes. */
function walk(diff: string, onLine: (line: string, kind: '+' | '-' | null, newLine: number, startsRun: boolean) => void) {
  let oldLeft = 0
  let newLeft = 0
  let newLine = 0
  let inRun = false
  for (const line of diff.split('\n')) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const h = line.match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
      if (h) {
        oldLeft = h[1] === undefined ? 1 : Number(h[1])
        newLeft = h[3] === undefined ? 1 : Number(h[3])
        newLine = Number(h[2]) + (newLeft === 0 ? 1 : 0)
      }
      inRun = false
      onLine(line, null, newLine, false)
      continue
    }
    const c = line[0]
    if (c === '+' || c === '-') {
      onLine(line, c, newLine, !inRun)
      inRun = true
      if (c === '+') { newLeft--; newLine++ } else oldLeft--
    } else {
      onLine(line, null, newLine, false)
      if (c === '\\') continue // "\ No newline at end of file"
      inRun = false
      oldLeft--
      newLeft--
      newLine++
    }
  }
}

/** Each file's part of a diff, by its new path (the old one for a deleted file). */
export function splitDiff(diff: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of diff.split(/^(?=diff --git )/m)) {
    const head = part.split(/^@@ /m, 1)[0]
    const name = head.match(/^rename to (.+)$/m)?.[1] ?? head.match(/^\+\+\+ (?:"b\/(.+)"|b\/(.+?))\t?$/m)?.slice(1).find(Boolean)
      ?? head.match(/^--- (?:"a\/(.+)"|a\/(.+?))\t?$/m)?.slice(1).find(Boolean)
      // No --- and +++ lines (binary or empty file): both names are the same, "a/x b/x".
      ?? head.match(/^diff --git "?a\/(.+?)"? "?b\/\1"?$/m)?.[1]
    if (name) out.set(name, part.trimEnd())
  }
  return out
}

/** The change blocks in one file's unified diff. */
export function parseBlocks(fileDiff: string): CodeBlock[] {
  const out: CodeBlock[] = []
  walk(fileDiff, (line, kind, newLine, startsRun) => {
    if (!kind) return
    if (startsRun) out.push({ id: `B${out.length + 1}`, startLine: newLine, endLine: newLine - 1, added: [], removed: [] })
    const b = out[out.length - 1]
    if (kind === '-') b.removed.push(line.slice(1))
    else {
      b.added.push(line.slice(1))
      b.endLine = newLine
    }
  })
  return out
}

/** One file's diff with a `[B1]` line before each block, so the AI can name blocks. */
export function numberBlocks(fileDiff: string): string {
  const out: string[] = []
  let n = 0
  walk(fileDiff, (line, _kind, _newLine, startsRun) => {
    if (startsRun) out.push(`[B${++n}]`)
    out.push(line)
  })
  return out.join('\n')
}

/** Changes when the code of the blocks does, not when they only move to other lines. */
export const blocksHash = (blocks: CodeBlock[]) =>
  createHash('sha256').update(JSON.stringify(blocks.map((b) => [b.added, b.removed]))).digest('hex').slice(0, 16)

const squash = (s: string) => s.replace(/\s+/g, '')

/** What to look for in the code: the first line of the quote that says something, as written and without a diff mark. */
function quoteKeys(evidence: string): string[] {
  for (const line of evidence.split('\n')) {
    const bare = line.trim().replace(/^`+|`+$/g, '')
    if ((bare.match(/\w/g)?.length ?? 0) >= 4) return [squash(bare), squash(bare.replace(/^[+-]/, ''))]
  }
  return []
}

/** Index of the first line holding one of the keys, or -1. */
function findLine(lines: string[], keys: string[]): number {
  for (const key of keys) {
    const i = lines.findIndex((l) => squash(l).includes(key))
    if (i >= 0) return i
  }
  return -1
}

/** An AI's answer isn't always in the shape it was asked for: keep what can be used. */
export function cleanNotes(list: unknown): (RawNote & { file: string })[] {
  if (!Array.isArray(list)) return []
  return list.filter((n) => n && typeof n.title === 'string' && typeof n.text === 'string').map((n) => ({
    file: String(n.file ?? ''), blocks: Array.isArray(n.blocks) ? n.blocks.map(String) : [], title: n.title, text: n.text,
    evidence: String(n.evidence ?? ''), unsure: n.unsure === true,
  }))
}

const common = (n: RawNote) => ({ title: n.title.trim(), text: n.text.trim() })

/** Check notes on an edited file. Blocks that don't exist are dropped, and a note whose quoted line isn't in its
 *  blocks is marked as a guess. */
export function checkNotes(raw: RawNote[], blocks: CodeBlock[]): Note[] {
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const taken = new Set<string>()
  const out: Note[] = []
  for (const n of raw) {
    const ids = [...new Set(n.blocks.map(blockId))].filter((id) => byId.has(id) && !taken.has(id))
    if (!ids.length || !n.title.trim()) continue
    ids.forEach((id) => taken.add(id))
    const own = ids.map((id) => byId.get(id)!)
    const keys = quoteKeys(n.evidence)
    let evidence: string | undefined
    let line: number | undefined
    // The proof can also be in the code that's gone: then point at where it was.
    for (const side of ['added', 'removed'] as const) {
      for (const b of own) {
        const i = evidence ? -1 : findLine(b[side], keys)
        if (i < 0) continue
        evidence = b[side][i].trim()
        line = side === 'added' ? b.startLine + i : b.startLine
      }
    }
    out.push({ ...common(n), blocks: ids, evidence, line, likely: n.unsure || !evidence })
  }
  return out
}

/** Check the key behaviors of a new file: same rule, against the whole file. */
export function checkPoints(raw: RawNote[], content: string): Note[] {
  const lines = content.split('\n')
  return raw.filter((n) => n.title.trim()).map((n) => {
    const i = findLine(lines, quoteKeys(n.evidence))
    return { ...common(n), blocks: [], evidence: i < 0 ? undefined : lines[i].trim(), line: i < 0 ? undefined : i + 1, likely: n.unsure || i < 0 }
  })
}

/** "b3", "[B3]" and "3" all mean B3. */
export const blockId = (s: string) => `B${s.replace(/\D/g, '')}`
