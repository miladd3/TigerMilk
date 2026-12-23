import { test } from 'node:test'
import assert from 'node:assert/strict'
import { columnOf } from '../../web/src/tasks/board.ts'

const run = (stage: 'spec' | 'implement' | 'verify', status: 'done' | 'failed') => ({ stage, status, startedAt: '' })
const pr = { number: 1, url: '' }

test('a waiting task is in the stage it waits in', () => {
  assert.equal(columnOf({ state: 'awaiting_spec_approval' }), 'spec')
  assert.equal(columnOf({ state: 'blocked', run: run('implement', 'done') }), 'build')
  assert.equal(columnOf({ state: 'ready_to_merge', pr }), 'review')
})
test('a failed task stays where it failed', () => {
  assert.equal(columnOf({ state: 'failed', run: run('spec', 'failed') }), 'spec')
  assert.equal(columnOf({ state: 'failed', run: run('implement', 'failed') }), 'build')
  assert.equal(columnOf({ state: 'failed', run: run('verify', 'failed'), pr }), 'build')
})
test('a pull request closed without merging is in review', () => assert.equal(columnOf({ state: 'failed', run: run('verify', 'done'), pr }), 'review'))
