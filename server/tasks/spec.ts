// The shape of a spec: what the spec agent may return (its words are in server/prompts).
// The spec has two parts. The contract (goal, checklist, files) is data the pipeline depends on; the page
// (HTML or Markdown, factory.yaml spec.format) explains it to the human.
import type { TaskSpec } from '../../shared/types.ts'

export const SPEC_SCHEMA = {
  type: 'object', required: ['goal', 'criteria', 'touchMap', 'page'],
  properties: {
    goal: { type: 'string' },
    criteria: { type: 'array', items: { type: 'string' } },
    touchMap: { type: 'array', items: { type: 'object', required: ['path', 'why'], properties: { path: { type: 'string' }, why: { type: 'string' } } } },
    page: { type: 'string' },
  },
}

const MAX_PAGE = 400_000

/** The page as the agent returned it, or undefined when there is nothing to show (the contract still works). */
export function cleanPage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const fenced = raw.trim().match(/^```(?:html|markdown|md)?\n([\s\S]*)\n```$/i)
  const page = (fenced ? fenced[1] : raw).trim()
  return page && page.length <= MAX_PAGE ? page : undefined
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

/** The page for the agent that builds it: the styling is of no use there. */
export function pageForBuild(page: string): string {
  return page.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '').trim()
}
