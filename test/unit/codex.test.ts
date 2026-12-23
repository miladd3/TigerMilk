import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmp } from '../helpers.ts'

process.env.TIGERMILK_DATA_DIR = tmp('tigermilk-unit-')
const { fromSnapshot } = await import('../../server/agents/codex.ts')
const { strictSchema } = await import('../../server/agents/schema.ts')

test('a full 5-hour window resumes at the 5-hour reset, not the weekly one', () => {
  const s = fromSnapshot({
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_000 },
    secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 9_000 },
    rateLimitReachedType: 'rate_limit_reached',
  })
  assert.deepEqual(s, { utilization: 100, resetsAt: 1_000_000, limited: true })
})

test('a full weekly window waits for the weekly reset', () => {
  const s = fromSnapshot({ primary: { usedPercent: 10, resetsAt: 1_000 }, secondary: { usedPercent: 100, resetsAt: 9_000 } })
  assert.equal(s.resetsAt, 9_000_000)
})

test('strict schemas: every property required, optional ones nullable, no extra properties', () => {
  const s = strictSchema({ type: 'object', required: ['a'], properties: { a: { type: 'string' }, b: { type: 'array', items: { type: 'object', required: [], properties: { c: { type: 'number' } } } } } })
  assert.deepEqual(s.required, ['a', 'b'])
  assert.equal(s.additionalProperties, false)
  assert.deepEqual(s.properties.b.anyOf[1], { type: 'null' })
  assert.deepEqual(s.properties.b.anyOf[0].items.required, ['c'])
  assert.equal(s.properties.b.anyOf[0].items.additionalProperties, false)
})
