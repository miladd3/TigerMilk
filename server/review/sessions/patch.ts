// apply_patch patches, as Codex and Copilot write them.
import { norm, significant, type SessionEdit } from './common.ts'

/** The files an apply_patch patch adds, changes or deletes. */
export function parsePatch(patch: string): Omit<SessionEdit, 'prompt' | 'at'>[] {
  const out: Omit<SessionEdit, 'prompt' | 'at'>[] = []
  let cur: Omit<SessionEdit, 'prompt' | 'at'> | undefined
  for (const line of patch.split('\n')) {
    const h = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/)
    if (h) {
      cur = { file: h[2].trim(), added: [], removed: [], ...(h[1] === 'Delete' ? { deleted: true } : {}) }
      out.push(cur)
      continue
    }
    const mv = line.match(/^\*\*\* Move to: (.+)$/)
    if (mv && cur) { cur.file = mv[1].trim(); continue }
    if (!cur || line.startsWith('***') || line.startsWith('@@')) continue
    const l = norm(line.slice(1))
    if (!significant(l)) continue
    if (line[0] === '+') cur.added.push(l)
    else if (line[0] === '-') cur.removed.push(l)
  }
  return out
}
