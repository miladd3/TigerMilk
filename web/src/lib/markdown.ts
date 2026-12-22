// Markdown → HTML for agent answers (GitHub flavor: tables, lists, links, code), wrapping `marked`.
// The text comes from an agent, so nothing in it becomes live HTML: raw tags are shown as text, only web and
// mail links are links, and images are links too (loading one would tell its server you are reading).
import { Marked } from 'marked'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function link(href: string, inner: string): string {
  return /^(https?:|mailto:)/i.test(href) ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : inner
}

const make = (headings: boolean) => new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => esc(text),
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens)
      return headings ? `<h${depth}>${text}</h${depth}>` : `<p><strong>${text}</strong></p>`
    },
    link({ href, tokens }) { return link(href, this.parser.parseInline(tokens)) },
    image: ({ href, text }) => link(href, esc(text || href)),
  },
})

const chat = make(false)
const page = make(true)

/** In a chat, headings are just bold lines; a whole page (a spec) keeps them. */
export function renderMarkdown(src: string, opts: { headings?: boolean } = {}): string {
  return (opts.headings ? page : chat).parse(src, { async: false })
}
