// The words and the shape of the spec stage: what the spec agent is asked for, and what it may return.
// The spec has two parts. The contract (goal, checklist, files) is data the pipeline depends on; the page
// (HTML or Markdown, factory.yaml spec.format) explains it to the human.
import type { SpecFormat, TaskSpec } from '../shared/types.ts'

export const SPEC_SYSTEM = 'You write short specs for coding tasks so a human can catch a wrong direction before code is written. Read the repo to ground the spec. Never edit files.'

const PAGE_RULES = `The page explains the change to the human who approves it. Rules for the page:
- Readable in under 3 minutes. A tiny change gets a few lines.
- Start with what will be different and why. Then how it will work, what you decided and why, and what could go wrong. Leave out what does not apply.
- Plain words and short sentences. Headings say their point.
- Don't repeat the criteria or the list of files: Factory shows them next to the page.
- Draw a diagram only when a flow, a state or a structure changes and a picture is quicker than a sentence. Label the arrows.`

export const SPEC_PAGE_PROMPT: Record<SpecFormat, string> = {
  html: `- page: the spec as an HTML page.

${PAGE_RULES}
- Return only what goes inside <body>, starting with an <h1>. Factory adds the styles, for light and dark: h1-h3, p, lists, tables, code, figure and figcaption look right without classes. Add a <style> only for something special, and use the CSS variables --ink, --muted, --line, --soft, --accent, --accent-ink (text on accent), --danger and --ok for colors.
- Draw diagrams as inline <svg> inside <figure>, with a viewBox at most 720 wide, no width or height, and text at 14 or more. Use currentColor for lines and text and var(--accent) for the one part that matters. Leave room around every label: nothing may overlap or be cut off.
- Scripts, remote files, forms and links to other sites do not work.`,
  md: `- page: the spec as Markdown.

${PAGE_RULES}
- Use headings, lists, bold and code only. Draw a diagram as plain text inside a code block, at most 70 characters wide.`,
}

export const SPEC_PROMPT = `Write the spec:
- goal: one or two sentences.
- criteria: a short checklist of acceptance criteria (each testable).
- touchMap: the files the implementation will change or add (repo-relative paths), each with a few words on why. Include tests.`

export const SPEC_CHANGE_PROMPT = 'This is a new draft of an existing spec. Start from the current draft: change what the human asked for, keep the rest, and keep the page and the lists in step with each other.'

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

const SHELL_CSS = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#15171b);--ink:light-dark(#15171b,#eceef1);--muted:light-dark(#555b65,#a2a8b1);--line:light-dark(#d3d6dc,#353a42);--soft:light-dark(#eceffd,#1d2340);--accent:light-dark(#2b3fcf,#4057e6);--accent-ink:#fff;--danger:light-dark(#c4352a,#ff7a6b);--ok:light-dark(#1f8a4c,#5cc98a)}
*{box-sizing:border-box}
body{margin:0;padding:20px;background:var(--bg);color:var(--ink);font:16px/1.55 'Atkinson Hyperlegible Next',system-ui,sans-serif;overflow-wrap:anywhere}
body>*{max-width:760px;margin-inline:auto}
body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}
h1{font-size:26px;line-height:1.15;margin:0 0 12px;text-wrap:balance}h2{font-size:19px;line-height:1.25;margin:28px 0 8px}h3{font-size:16px;margin:20px 0 4px}
p,ul,ol,table,pre,figure{margin:0 0 12px}ul,ol{padding-left:22px}li{margin-bottom:4px}
code,pre{font-family:ui-monospace,Menlo,monospace;font-size:.9em}pre{padding:12px;overflow-x:auto;border:1px solid var(--line)}
table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse}th,td{padding:6px 10px;border:1px solid var(--line);text-align:left;vertical-align:top}th{background:var(--soft)}
figure{margin-block:20px}figcaption{margin-top:8px;color:var(--muted);font-size:14px}
svg{display:block;max-width:100%;height:auto;font-family:inherit}img{max-width:100%}`

/** The document that is shown: the agent's body in Factory's styles, or its own document if it wrote a whole one. */
export function pageDocument(page: string): string {
  if (/<html[\s>]|<!doctype/i.test(page)) return page
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Spec</title><style>${SHELL_CSS}</style></head><body>${page}</body></html>`
}
