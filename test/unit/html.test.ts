import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageTitle, splitHtml } from '../../shared/html.ts'
import { cardBox, heightFollower, isBig } from '../../web/src/shared/card-height.ts'

const page = '<!doctype html>\n<html><head><title>Retry &amp; wait</title></head><body>hi</body></html>'

test('a whole document in an html block is a page, everything else is text', () => {
  assert.deepEqual(splitHtml(`Before\n\n\`\`\`html\n${page}\n\`\`\`\n\nAfter`), [
    { kind: 'text', text: 'Before' }, { kind: 'html', html: page }, { kind: 'text', text: 'After' },
  ])
  const snippet = 'Use this:\n\n```html\n<b>x</b>\n```'
  assert.deepEqual(splitHtml(snippet), [{ kind: 'text', text: snippet }])
  // A longer fence can hold code fences.
  const nested = `${page}\n\`\`\`\nmore`
  assert.deepEqual(splitHtml(`\`\`\`\`html\n${nested}\n\`\`\`\``), [{ kind: 'html', html: nested }])
  // The agent forgot the closing fence.
  assert.deepEqual(splitHtml(`\`\`\`html\n${page}`), [{ kind: 'html', html: page }])
})

test('while the reply is written a page never flashes as code', () => {
  const reply = `Here.\n\n\`\`\`html\n${page}\n\`\`\`\n\nDone.`
  for (let i = 1; i <= reply.length; i++) {
    for (const p of splitHtml(reply.slice(0, i), true)) {
      if (p.kind === 'text') assert.ok(!/doctype|<html|```html/.test(p.text), `at ${i}: ${p.text}`)
    }
  }
  assert.equal(splitHtml(reply.slice(0, reply.indexOf('hi')), true).at(-1)!.kind, 'drawing')
})

test('page titles', () => {
  assert.equal(pageTitle(page), 'Retry & wait')
  assert.equal(pageTitle('<html></html>'), 'Page')
})

test('a card follows its page, but not into a loop', () => {
  const f = heightFollower()
  assert.equal(f(400, 0), 400)
  assert.equal(f(900, 100), 900)
  assert.equal(f(300, 200), 300)
  // 100vh plus padding: grows by the same bit each time the frame follows.
  let h = 300
  for (let t = 210; t < 400; t += 16) h = f(h + 32, t)
  assert.equal(h, 300)
  assert.equal(heightFollower()(1e9, 0), 20_000)
})

test('a big page is zoomed out to fit its card', () => {
  assert.deepEqual(cardBox({ height: 300, wide: 0, big: false }, 700), { width: 700, height: 300, scale: 1 })
  // A diagram wider than the card is still shown whole.
  assert.deepEqual(cardBox({ height: 300, wide: 1400, big: false }, 700), { width: 1400, height: 300, scale: 0.5 })
  assert.deepEqual(cardBox({ height: 5000, wide: 0, big: true }, 640), { width: 1280, height: 900, scale: 0.5 })
  // A phone gets the page's phone layout.
  assert.deepEqual(cardBox({ height: 5000, wide: 0, big: true }, 360), { width: 360, height: 600, scale: 1 })
  assert.ok(isBig(1500, 700) && !isBig(1500, 360) && !isBig(800, 700))
})
