// HTML an agent wrote, served as a sealed page (SPEC §6.5). The CSP `sandbox` header gives it an origin of
// its own: it can run scripts, but it can't read TigerMilk's storage (where the sign-in is) or call its API.
// The same address works in the chat, full screen and in a new tab. A frame or a new tab can't send the
// sign-in header, so the address itself is the secret: a random 128-bit key.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerResponse } from 'node:http'
import * as db from './db.ts'
import { pageTitle, splitHtml } from '../../shared/html.ts'
import type { ReplyPart } from '../../shared/types.ts'

export const PATH = /^\/html\/([0-9a-f]{32})$/

const asset = (name: string) => readFileSync(join(import.meta.dirname, 'htmlcard', name), 'utf8')
const META = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
const HEAD = `${META}<style>${asset('base.css')}</style><script>${asset('runtime.js')}</script>`
const SPEC_HEAD = `${META}<title>Spec</title><style>${asset('base.css')}${asset('spec.css')}</style>`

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

/** TigerMilk's styles and script go first in the head, so the page can override the styles. */
function withHead(html: string, head = HEAD): string {
  const at = html.match(/<head(?:\s[^>]*)?>/i) ?? html.match(/<html(?:\s[^>]*)?>/i) ?? html.match(/^\s*<!doctype[^>]*>/i)
  const end = at ? at.index! + at[0].length : 0
  return `${html.slice(0, end)}${head}${html.slice(end)}`
}

/**
 * A spec's page is stricter than a card: only TigerMilk's own script runs (it reports the height), and nothing
 * is loaded from anywhere. The page is written by an agent that read the repository, so it must have no way
 * to send what it read elsewhere: meta (refresh), link and base do nothing here.
 */
function serveSpec(page: string, res: ServerResponse) {
  const nonce = randomBytes(16).toString('base64')
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'`,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-cache',
  })
  const inert = page.replace(/<(\/?)(meta|link|base)\b/gi, '<$1x-$2')
  const html = /<html[\s>]|<!doctype/i.test(inert) ? inert : `<!doctype html><html lang="en"><head></head><body>${inert}</body></html>`
  res.end(withHead(html, `${SPEC_HEAD}<script nonce="${nonce}">${asset('runtime.js')}</script>`))
}

export function serve(key: string, res: ServerResponse) {
  const card = db.get<{ html: string }>('SELECT html FROM html_cards WHERE key = ?', key)
  const spec = card ? undefined : db.get<{ page: string }>("SELECT page FROM spec_drafts WHERE key = ? AND format = 'html' AND page IS NOT NULL", key)
  if (spec) return serveSpec(spec.page, res)
  if (!card) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('This page no longer exists.')
    return
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    // Popups: links in a new tab open normal pages. Modals work in a new tab only: the frame in the chat doesn't
    // allow them, or a page could block TigerMilk with alerts. Never add allow-same-origin.
    'content-security-policy': "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-cache',
  })
  res.end(withHead(card.html))
}
