// The Spec stage: an agent reads the repo and writes a draft of the spec.
import { randomBytes } from 'node:crypto'
import * as db from '../shared/db.ts'
import * as prompts from '../shared/prompts.ts'
import { notify } from '../shared/events.ts'
import { classify } from '../repos/config.ts'
import type { AgentRequest } from '../agents/types.ts'
import { spec, draftRow, keepDecisions, useDraft, taskText, draftText, specTalk } from './spec.ts'
import type { Outcome, Setup } from './stages.ts'
import { type TaskRow, taskRow, setState } from './store.ts'
import type { TigerMilkConfig, TouchItem } from '../../shared/types.ts'

const SPEC_SCHEMA = {
  type: 'object', required: ['goal', 'criteria', 'touchMap', 'page'],
  properties: {
    goal: { type: 'string' },
    criteria: { type: 'array', items: { type: 'string' } },
    touchMap: { type: 'array', items: { type: 'object', required: ['path', 'why'], properties: { path: { type: 'string' }, why: { type: 'string' } } } },
    page: { type: 'string' },
  },
}

/** What the agent gets: the task, and the draft to change when there is one. */
export function specRequest(t: TaskRow, repoPath: string, { cfg, prompts: set }: Setup, fb: string): AgentRequest {
  const prev = spec(t.id)
  const talk = prev ? specTalk(t.id, draftRow(t.id)?.at ?? '') : ''
  return {
    cwd: repoPath, tools: 'read', schema: SPEC_SCHEMA,
    ...prompts.fill(set, 'spec', {
      task: taskText(t), feedback: fb,
      draft: prev ? prompts.text(set, 'spec-change', { draft: draftText(prev, draftRow(t.id)?.page ?? undefined) }) : '',
      talk: talk ? `What the human and an agent said about this draft (context):\n${talk}` : '',
      page_rules: prompts.text(set, `spec-page-${cfg.spec.format}`),
    }),
  }
}

const MAX_PAGE = 400_000

/** The page as the agent returned it, or undefined when there is nothing to show (the contract still works). */
function cleanPage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const fenced = raw.trim().match(/^```(?:html|markdown|md)?\n([\s\S]*)\n```$/i)
  const page = (fenced ? fenced[1] : raw).trim()
  return page && page.length <= MAX_PAGE ? page : undefined
}

/** Keep the agent's draft. Without the spec gate the task goes straight on. */
export function finishSpec(id: number, data: any, cfg: TigerMilkConfig): Outcome {
  // Validate at the boundary: the agent's answer.
  if (!data || typeof data.goal !== 'string' || !Array.isArray(data.criteria) || !Array.isArray(data.touchMap)) throw new Error('spec agent returned an invalid spec')
  const touchMap: TouchItem[] = data.touchMap
    .filter((x: any) => x && typeof x.path === 'string')
    .map((x: any) => ({ path: x.path.replace(/^\.?\//, ''), why: String(x.why ?? ''), class: classify(x.path.replace(/^\.?\//, ''), cfg).class, classSource: 'rule' as const }))
  const fresh = { goal: String(data.goal), criteria: data.criteria.map(String), touchMap: touchMap.map((t) => ({ ...t })) }
  const current = { ...fresh, touchMap: keepDecisions(id, touchMap) }
  const n = (db.get<{ n: number | null }>('SELECT MAX(n) AS n FROM spec_drafts WHERE task_id = ?', id)?.n ?? 0) + 1
  const asked = n > 1 ? db.get<{ comment: string | null }>("SELECT comment FROM approvals WHERE task_id = ? AND gate = 'spec_approval' AND decision = 'changes_requested' ORDER BY id DESC LIMIT 1", id)?.comment : undefined
  const page = cleanPage(data.page)
  db.run('INSERT INTO spec_drafts (task_id, n, original, current, page, format, prompt, at, key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, n, JSON.stringify(fresh), JSON.stringify(current), page ?? null, cfg.spec.format, asked ?? null, db.now(), randomBytes(16).toString('hex'))
  useDraft(id, n, current, fresh)
  if (!cfg.gates.spec_approval) return { then: 'next' }
  setState(id, 'awaiting_spec_approval')
  notify('Spec ready for approval', `#${id} ${taskRow(id).title}`, id)
  return { then: 'wait' }
}
