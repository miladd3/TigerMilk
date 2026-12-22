import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placeCard } from '../../web/src/review/place.ts'

const view = { left: 300, top: 200, right: 1100, bottom: 800 }
const card = { width: 360, height: 150 }
const block = (top: number, bottom: number) => ({ left: 300, right: 1100, top, bottom })

test('above the block when there is room', () => assert.deepEqual(placeCard(block(500, 540), view, card, 600), { left: 552, top: 344 }))
test('below a block near the top', () => assert.deepEqual(placeCard(block(210, 250), view, card, 600), { left: 552, top: 256 }))
test('top right when the block fills the view', () => assert.deepEqual(placeCard(block(200, 800), view, card, 600), { left: 732, top: 208 }))
test('stays inside the view sideways', () => {
  assert.equal(placeCard(block(500, 540), view, card, 310).left, 308)
  assert.equal(placeCard(block(500, 540), view, card, 1090).left, 732)
})
test('a phone card covers the line numbers instead of running off the screen', () =>
  assert.equal(placeCard(block(500, 540), { left: 64, top: 100, right: 390, bottom: 844 }, { width: 374, height: 150 }, 200).left, 8))
