// A task's spec: its drafts, the human's edits and locks, and its text for the agents.
// The spec has two parts. The contract (goal, checklist, files) is data the pipeline depends on; the page
// (HTML or Markdown, tigermilk.yaml spec.format) explains it to the human.
import { matchesGlob } from 'node:path'
import * as db from '../shared/db.ts'
import { HttpError } from '../repos/repos.ts'
import { classify } from '../repos/config.ts'
import { type TaskRow, taskRow } from './store.ts'
import type { TigerMilkConfig, FileClass, SpecDraftInfo, SpecFormat, SpecPage, TaskSpec, TouchItem } from '../../shared/types.ts'

export type Contract = Omit<TaskSpec, 'updatedAt'>
interface SpecRow { goal: string; criteria: string; touch_map: string; updated_at: string; original: string | null; draft: number | null }

export interface DraftRow { n: number; original: string; current: string; page: string | null; format: SpecFormat; prompt: string | null; at: string; key: string }

export function spec(taskId: number): TaskSpec | undefined {
  const r = db.get<SpecRow>('SELECT * FROM specs WHERE task_id = ?', taskId)
  return r ? { goal: r.goal, criteria: JSON.parse(r.criteria), touchMap: JSON.parse(r.touch_map), updatedAt: r.updated_at } : undefined
}

/** The spec as the agent wrote it, before the human edited it. */
export function originalSpec(taskId: number): TaskSpec | undefined {
  const r = db.get<SpecRow>('SELECT * FROM specs WHERE task_id = ?', taskId)
  return r?.original ? JSON.parse(r.original) : undefined
}

export function saveSpec(taskId: number, s: Omit<TaskSpec, 'updatedAt'>, original?: Omit<TaskSpec, 'updatedAt'>) {
  const at = db.now()
  db.run(`INSERT INTO specs (task_id, goal, criteria, touch_map, updated_at, original) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET goal = excluded.goal, criteria = excluded.criteria, touch_map = excluded.touch_map,
      updated_at = excluded.updated_at, original = COALESCE(excluded.original, original)`,
  taskId, s.goal, JSON.stringify(s.criteria), JSON.stringify(s.touchMap), at, original ? JSON.stringify({ ...original, updatedAt: at }) : null)
  // The draft it belongs to remembers the human's edits too, so going back to it brings them back.
  db.run('UPDATE spec_drafts SET current = ? WHERE task_id = ? AND n = (SELECT draft FROM specs WHERE task_id = ?)',
    JSON.stringify({ goal: s.goal, criteria: s.criteria, touchMap: s.touchMap }), taskId, taskId)
}

export function draftRow(taskId: number): DraftRow | undefined {
  return db.get<DraftRow>('SELECT d.* FROM spec_drafts d JOIN specs s ON s.task_id = d.task_id AND s.draft = d.n WHERE d.task_id = ?', taskId)
}

export function draftInfos(taskId: number): SpecDraftInfo[] {
  return db.all<DraftRow>('SELECT n, format, prompt, at FROM spec_drafts WHERE task_id = ? ORDER BY n', taskId)
    .map((d) => ({ n: d.n, format: d.format, prompt: d.prompt ?? undefined, at: d.at }))
}

export function specPage(taskId: number): SpecPage | undefined {
  const d = draftRow(taskId)
  const s = spec(taskId)
  if (!d?.page || !s) return undefined
  const o: Contract = JSON.parse(d.original)
  const stale = o.goal.trim() !== s.goal.trim() || JSON.stringify(o.criteria.map((c) => c.trim())) !== JSON.stringify(s.criteria.map((c) => c.trim()))
  return { n: d.n, format: d.format, ...(d.format === 'md' ? { text: d.page } : { url: `/html/${d.key}` }), stale }
}

/** A draft keeps what the human decided before it: their classes and their locks. */
export function keepDecisions(taskId: number, touchMap: TouchItem[]): TouchItem[] {
  const out = touchMap.map((t) => ({ ...t }))
  for (const old of spec(taskId)?.touchMap ?? []) {
    const now = out.find((t) => t.path === old.path)
    if (now && old.classSource === 'human') Object.assign(now, { class: old.class, classSource: 'human' })
    if (old.locked) {
      if (now) now.locked = true
      else out.push({ ...old })
    }
  }
  return out
}

/** Make a draft the task's spec. */
export function useDraft(taskId: number, n: number, current: Contract, original: Contract) {
  db.tx(() => {
    db.run('DELETE FROM specs WHERE task_id = ?', taskId)
    saveSpec(taskId, current, original)
    db.run('UPDATE specs SET draft = ? WHERE task_id = ?', n, taskId)
  })
}

/** A spec edited by the human, checked at the boundary. Classes that differ from the rules count as the human's. */
export function validateSpec(raw: unknown, cfg: TigerMilkConfig): Omit<TaskSpec, 'updatedAt'> {
  const bad = (m: string) => new HttpError(400, `spec: ${m}`)
  if (!raw || typeof raw !== 'object') throw bad('expected an object')
  const x = raw as Record<string, unknown>
  if (typeof x.goal !== 'string' || !x.goal.trim()) throw bad('the goal is empty')
  if (!Array.isArray(x.criteria) || x.criteria.length > 50 || !x.criteria.every((c) => typeof c === 'string')) throw bad('criteria must be a list of texts')
  if (!Array.isArray(x.touchMap) || x.touchMap.length > 200) throw bad('touchMap must be a list')
  const seen = new Set<string>()
  const touchMap = x.touchMap.map((raw): TouchItem => {
    const t = (raw ?? {}) as Record<string, unknown>
    const path = typeof t.path === 'string' ? t.path.trim().replace(/^\.?\//, '') : ''
    if (!path || path.startsWith('/') || path.split('/').includes('..')) throw bad(`bad path: ${JSON.stringify(t.path)}`)
    if (seen.has(path)) throw bad(`${path} is listed twice`)
    seen.add(path)
    const cls = t.class === 'important' || t.class === 'boring' ? (t.class as FileClass) : classify(path, cfg).class
    return {
      path, why: typeof t.why === 'string' ? t.why.slice(0, 500) : '', class: cls,
      classSource: cls === classify(path, cfg).class ? 'rule' : 'human', locked: t.locked === true || undefined,
    }
  })
  return { goal: x.goal.trim().slice(0, 4000), criteria: x.criteria.map((c) => (c as string).trim()).filter(Boolean).map((c) => c.slice(0, 1000)), touchMap }
}

/** Paths the human locked ("Don't touch"): files or globs. */
export function lockedPaths(taskId: number): string[] {
  return (spec(taskId)?.touchMap ?? []).filter((t) => t.locked).map((t) => t.path)
}

export const isLocked = (path: string, locks: string[]) => locks.some((g) => g === path || matchesGlob(path, g))
export const taskText = (t: TaskRow) => `Task: ${t.title}${t.body ? `\n\nDetails:\n${t.body}` : ''}`

export function specText(taskId: number): string | undefined {
  const s = spec(taskId)
  if (!s) return undefined
  const touch = s.touchMap.filter((t) => !t.locked)
  const locks = s.touchMap.filter((t) => t.locked)
  return `Task: ${taskRow(taskId).title}
Spec (approved by the human):
Goal: ${s.goal}
Acceptance criteria:
${s.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}
Touch map:
${touch.map((t) => `- ${t.path} (${t.class}): ${t.why}`).join('\n')}${locks.length ? `
Locked by the human, do not change (files or globs): ${locks.map((t) => t.path).join(', ')}` : ''}`
}

/** The current draft for the agent that rewrites it. */
export function draftText(s: TaskSpec, page?: string): string {
  const locks = s.touchMap.filter((t) => t.locked).map((t) => t.path)
  return `Current draft:
Goal: ${s.goal}
Criteria:
${s.criteria.map((c) => `- ${c}`).join('\n')}
Touch map:
${s.touchMap.filter((t) => !t.locked).map((t) => `- ${t.path}: ${t.why}`).join('\n')}${locks.length ? `\nLocked by the human, the change must do without them: ${locks.join(', ')}` : ''}${page ? `\nPage:\n<page>\n${page}\n</page>` : ''}`
}

/** What the agent answering questions about the spec needs to know, and when that last changed. */
export function specForChat(taskId: number): { text: string; at: string } {
  const s = spec(taskId)
  if (!s) throw new HttpError(409, 'there is no spec yet')
  const t = taskRow(taskId)
  return { text: `Task: ${t.title}${t.body ? `\n${t.body}` : ''}\n\n${draftText(s, draftRow(taskId)?.page ?? undefined)}`, at: s.updatedAt }
}

/** What was said in the spec's chat since a time (set by discussions.ts, which builds on this module). */
export let specTalk: (taskId: number, since: string) => string = () => ''

export function setSpecTalk(f: typeof specTalk) {
  specTalk = f
}
