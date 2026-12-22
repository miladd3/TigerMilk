// Finds the HTML pages in an agent's reply (SPEC §6.5). A page is a ```html block holding a whole document;
// a shorter snippet stays a code block.

export type Piece = { kind: 'text'; text: string } | { kind: 'html'; html: string } | { kind: 'drawing' }

const PAGE = /^(`{3,})html[^\n]*\n(?=\s*<(?:!doctype\s+html|html)[\s>])/im

/** `writing`: the reply is still coming in, so a page without its closing fence is one being drawn. */
export function splitHtml(reply: string, writing = false): Piece[] {
  const out: Piece[] = []
  const text = (t: string) => { if (t.trim()) out.push({ kind: 'text', text: t.trim() }) }
  let rest = reply
  for (;;) {
    const open = rest.match(PAGE)
    if (!open) break
    text(rest.slice(0, open.index))
    const body = rest.slice(open.index! + open[0].length)
    const close = body.match(new RegExp(`^${open[1]}[ \\t]*$`, 'm'))
    if (!close && writing) return [...out, { kind: 'drawing' }]
    out.push({ kind: 'html', html: (close ? body.slice(0, close.index) : body).trim() })
    rest = close ? body.slice(close.index! + close[0].length) : ''
  }
  // Don't flash the first line of a page as code before it is known to be one.
  if (writing) {
    const start = rest.match(/^`{3,}(?:html)?[^\S\n]*(?:\n\s*(?:<[!a-z ]{0,14})?)?$/im)
    if (start && start.index! + start[0].length === rest.length) return (text(rest.slice(0, start.index)), out)
  }
  text(rest)
  return out
}

export function pageTitle(html: string): string {
  const t = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? ''
  const plain = t.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]!)
  return plain.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Page'
}
