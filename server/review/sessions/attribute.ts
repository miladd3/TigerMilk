// Which prompt wrote which change: an edit the agent made is matched to the diff by its lines. No AI here.
import { isAbsolute, resolve } from 'node:path'
import { MATCH, norm, significant, slash, type Attribution, type DiffFile, type Session, type SessionEdit } from './common.ts'
import type { AgentPrompt, FileAsk } from '../../../shared/types.ts'

/** The changed file an edit was made to, if any. */
function targetOf(e: SessionEdit, cwd: string, repo: string, paths: string[]): string | undefined {
  if (!isAbsolute(e.file) && !cwd) return undefined
  const abs = slash(isAbsolute(e.file) ? e.file : resolve(cwd, e.file))
  const root = slash(repo)
  const exact = paths.find((p) => abs === `${root}/${p}`)
  if (exact || !e.clone) return exact
  // Made in another clone of this repository (checked by readSessions): the longest changed path it ends with.
  return paths.filter((p) => abs.endsWith(`/${p}`)).sort((a, b) => b.length - a.length)[0]
}

/** Which prompt wrote each change, and which changes no agent session wrote. Pure: sessions and diff in. */
export function attribute(sessions: Session[], repo: string, files: DiffFile[]): Attribution {
  const paths = files.map((f) => f.path)
  const ordered = [...sessions].sort((a, b) => (a.prompts[0]?.at ?? '').localeCompare(b.prompts[0]?.at ?? ''))
  // Every edit to a changed file, oldest first, with the prompt that asked for it.
  const byFile = new Map<string, { added: Set<string>; removed: Set<string>; deleted?: boolean; noRemoved?: boolean; key: string }[]>()
  ordered.forEach((s, si) => {
    for (const e of s.edits) {
      const path = targetOf(e, s.cwd, repo, paths)
      if (!path) continue
      const list = byFile.get(path) ?? []
      list.push({ added: new Set(e.added), removed: new Set(e.removed), deleted: e.deleted, noRemoved: e.noRemoved, key: `${si}:${Math.max(e.prompt, 0)}` })
      byFile.set(path, list)
    }
  })

  const used = new Map<string, number>() // prompt key → how many files it changed
  const results = new Map<string, { blocks: Record<string, string | null>; extra: Record<string, string[]>; matched: number; total: number; keys: Set<string> }>()
  let anyMatch = false
  for (const f of files) {
    const edits = byFile.get(f.path) ?? []
    const r = { blocks: {} as Record<string, string | null>, extra: {} as Record<string, string[]>, matched: 0, total: 0, keys: new Set<string>() }
    for (const b of f.blocks) {
      const votes = new Map<string, number>()
      let total = 0
      const unmatched: string[] = []
      // An edit logged without what it replaced can't vouch for removed lines, nor count them against the agent.
      const blindRemoved = edits.some((e) => e.noRemoved)
      const vote = (line: string, side: 'added' | 'removed') => {
        const l = norm(line)
        if (!significant(l)) return
        if (side === 'removed' && blindRemoved && !edits.some((e) => e.removed.has(l) || e.deleted)) return
        total++
        if (side === 'added') unmatched.push(l)
        // The latest edit that wrote (or removed) this line made the change.
        for (let i = edits.length - 1; i >= 0; i--) {
          if (edits[i][side].has(l) || (side === 'removed' && edits[i].deleted)) {
            votes.set(edits[i].key, (votes.get(edits[i].key) ?? 0) + 1)
            if (side === 'added') unmatched.pop()
            return
          }
        }
      }
      for (const l of b.added) vote(l, 'added')
      for (const l of b.removed) vote(l, 'removed')
      const best = [...votes].sort((x, y) => y[1] - x[1])[0]?.[0]
      const matched = [...votes.values()].reduce((s, v) => s + v, 0)
      // Only brackets or blank lines: nothing that tells who wrote it.
      if (!total) continue
      const own = best !== undefined && matched / total >= MATCH
      r.blocks[b.id] = own ? best : null
      // Lines in the agent's change that it didn't write: easy to miss, since the rest of the change is the agent's.
      if (own && unmatched.length) r.extra[b.id] = unmatched.slice(0, 5)
      // Every prompt that wrote a line of the file counts for it, even where another wrote most of the change.
      for (const k of votes.keys()) r.keys.add(k)
      if (own) anyMatch = true
      r.matched += matched
      r.total += total
    }
    for (const k of r.keys) used.set(k, (used.get(k) ?? 0) + 1)
    results.set(f.path, r)
  }
  if (!anyMatch) return { prompts: [], files: new Map() }

  // Every prompt of the sessions that wrote part of this change, in the order they were asked.
  const involved = new Set([...used.keys()].map((k) => Number(k.split(':')[0])))
  const ids = new Map<string, string>()
  const prompts: AgentPrompt[] = []
  ordered.forEach((s, si) => {
    if (!involved.has(si)) return
    s.prompts.forEach((p, pi) => {
      const id = `P${prompts.length + 1}`
      ids.set(`${si}:${pi}`, id)
      prompts.push({ id, agent: s.agent, text: p.text, at: p.at, session: s.id, files: used.get(`${si}:${pi}`) ?? 0 })
    })
  })
  const out = new Map<string, FileAsk>()
  for (const [path, r] of results) {
    // A pure rename or a binary file: nothing to match, so nothing to say about it.
    if (!r.total) continue
    const blocks: Record<string, string | null> = {}
    for (const [b, k] of Object.entries(r.blocks)) blocks[b] = k ? ids.get(k) ?? null : null
    const promptIds = prompts.filter((p) => [...r.keys].some((k) => ids.get(k) === p.id)).map((p) => p.id)
    out.set(path, { prompts: promptIds, blocks, fromAgent: Math.min(1, r.matched / r.total),
      ...(Object.keys(r.extra).length ? { extra: r.extra } : {}) })
  }
  return { prompts, files: out }
}
