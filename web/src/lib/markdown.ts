// Markdown → HTML for agent answers (GitHub flavor: tables, lists, links, code), wrapping `marked`.
// The text comes from an agent, so nothing in it becomes live HTML: raw tags are shown as text, only web and
// mail links are links, and images are links too (loading one would tell its server you are reading).
import { Marked } from 'marked'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function link(href: string, inner: string): string {
  return /^(https?:|mailto:)/i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : inner
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => esc(text),
    heading({ tokens }) { return `<p><strong>${this.parser.parseInline(tokens)}</strong></p>` },
    link({ href, tokens }) { return link(href, this.parser.parseInline(tokens)) },
    image: ({ href, text }) => link(href, esc(text || href)),
  },
})

export function renderMarkdown(src: string): string {
  return marked.parse(src, { async: false })
}
