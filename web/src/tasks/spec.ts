// What the human changed on a spec, in words (the spec editor's counter and the timeline's spec card).
import type { TaskSpec } from '@shared/types'

type SpecLike = Pick<TaskSpec, 'goal' | 'criteria' | 'touchMap'>

export function specEdits(before: SpecLike, after: SpecLike): string[] {
  const out: string[] = []
  if (before.goal.trim() !== after.goal.trim()) out.push('rewrote the goal')
  const was = new Set(before.criteria.map((c) => c.trim()))
  const now = new Set(after.criteria.map((c) => c.trim()))
  const added = [...now].filter((c) => !was.has(c)).length
  const dropped = [...was].filter((c) => !now.has(c)).length
  const changed = Math.min(added, dropped)
  if (changed) out.push(`changed ${changed} criteri${changed === 1 ? 'on' : 'a'}`)
  if (added > changed) out.push(`added ${added - changed} criteri${added - changed === 1 ? 'on' : 'a'}`)
  if (dropped > changed) out.push(`dropped ${dropped - changed} criteri${dropped - changed === 1 ? 'on' : 'a'}`)
  const old = new Map(before.touchMap.map((t) => [t.path, t]))
  for (const t of after.touchMap) {
    const o = old.get(t.path)
    if (t.locked && !o?.locked) out.push(`locked ${t.path}`)
    else if (!t.locked && o?.locked) out.push(`unlocked ${t.path}`)
    if (o && !t.locked && o.class !== t.class) out.push(`marked ${t.path} ${t.class}`)
  }
  return out
}
