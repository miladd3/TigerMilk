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
- Return only what goes inside <body>, starting with an <h1>. Factory adds the styles, for light and dark: headings, paragraphs, lists, tables, code, figure and figcaption look right without classes. Add a <style> only for something special, and use the CSS variables --bg, --surface, --text, --muted, --border, --accent (text on it: --bg), --red, --green, --yellow for colors.
- Draw diagrams as inline <svg> inside <figure>, with a viewBox 480 to 640 wide, no width or height, and text at 14 or more. Draw a flow of more than four steps from top to bottom. Use currentColor for lines and text and var(--accent) for the one part that matters. Leave room around every label: nothing may overlap or be cut off.
- Scripts, forms and remote files do not work.`,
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

export const SPEC_CHAT_PROMPT = `You answer the owner's questions about a spec before they approve it. This is a Factory spec chat, next to the spec on its page. Read the code to check your answers, and say when you are not sure. Be brief and concrete.
You can't change anything here, neither files nor the spec. When they want the spec changed, say in a sentence what would change and that they can press "Put this in the spec". Don't write the new spec in the chat.
When a diagram answers better than text, show it as an HTML page in your reply: one block that starts with \`\`\`html on its own line, then <!doctype html>, and has a <title>. It is one self-contained document, about 700px wide or 360px on a phone. Use the CSS variables --bg, --surface, --text, --muted, --border, --accent, --red, --green, --yellow, and no vh units.`
