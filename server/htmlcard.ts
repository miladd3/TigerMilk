// HTML an agent wrote, served as a sealed page (SPEC §6.5). The CSP `sandbox` header gives it an origin of
// its own: it can run scripts, but it can't read Factory's storage (where the sign-in is) or call its API.
// The same address works in the chat, full screen and in a new tab. A frame or a new tab can't send the
// sign-in header, so the address itself is the secret: a random 128-bit key.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerResponse } from 'node:http'
import * as db from './db.ts'
import { pageTitle, splitHtml } from '../shared/html.ts'
import type { ReplyPart } from '../shared/types.ts'

export const PATH = /^\/html\/([0-9a-f]{32})$/

const asset = (name: string) => readFileSync(join(import.meta.dirname, 'htmlcard', name), 'utf8')
const HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${asset('base.css')}</style><script>${asset('runtime.js')}</script>`

/** Keep the pages of a new reply. */
export function store(messageId: number, reply: string) {
  splitHtml(reply).filter((p) => p.kind === 'html').forEach((p, n) => {
    db.run('INSERT INTO html_cards (key, message_id, n, title, html) VALUES (?, ?, ?, ?, ?)', randomBytes(16).toString('hex'), messageId, n, pageTitle(p.html), p.html)
  })
}

export function parts(messageId: number, reply: string): ReplyPart[] {
  const pieces = splitHtml(reply)
  if (!pieces.some((p) => p.kind === 'html')) return [{ kind: 'text', text: reply }]
  const cards = db.all<{ key: string; title: string }>('SELECT key, title FROM html_cards WHERE message_id = ? ORDER BY n', messageId)
  return pieces.map((p) => {
    if (p.kind !== 'html') return p
    const c = cards.shift()
    return c ? { kind: 'html', title: c.title, url: `/html/${c.key}` } : { kind: 'text', text: '(page missing)' }
  })
}

/** Factory's styles and script go first in the head, so the page can override the styles. */
function withHead(html: string): string {
  const at = html.match(/<head(?:\s[^>]*)?>/i) ?? html.match(/<html(?:\s[^>]*)?>/i) ?? html.match(/^\s*<!doctype[^>]*>/i)
  const end = at ? at.index! + at[0].length : 0
  return `${html.slice(0, end)}${HEAD}${html.slice(end)}`
}

export function serve(key: string, res: ServerResponse) {
  const card = db.get<{ html: string }>('SELECT html FROM html_cards WHERE key = ?', key)
  if (!card) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('This page no longer exists.')
    return
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    // Popups: links in a new tab open normal pages. Never add allow-same-origin.
    'content-security-policy': "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-cache',
  })
  res.end(withHead(card.html))
}
