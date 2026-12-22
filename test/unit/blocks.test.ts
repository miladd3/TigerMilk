import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blocksHash, checkNotes, checkPoints, numberBlocks, parseBlocks, type RawNote } from '../../server/review/blocks.ts'

const diff = (...hunks: string[]) => ['diff --git a/x.ts b/x.ts', '--- a/x.ts', '+++ b/x.ts', ...hunks].join('\n')
const MIXED = diff(
  '@@ -1,6 +1,7 @@',
  '+import { a } from "a"', //      line 1   B1 added only, at the start
  ' keep()', //                     line 2
  '-old(total)', //                          B2 replaced
  '+if (!cart.items.length) return', // line 3
  '+next(total)', //                line 4
  ' keep2()', //                    line 5
  '-gone(forever)', //                       B3 removed only
  ' keep3()', //                    line 6
  ' keep4()', //                    line 7
  '@@ -20,1 +21,2 @@',
  ' last()', //                     line 21
  '+--counter', //                  line 22  B4 added at the end, looks like a diff header
  '\\ No newline at end of file',
)
const note = (o: Partial<RawNote>): RawNote => ({ blocks: ['B2'], title: 'T', text: 'x', evidence: 'next(total)', unsure: false, ...o })
const blocks = parseBlocks(MIXED)

test('finds added, replaced, removed and end-of-file blocks', () => {
  assert.deepEqual(blocks.map((b) => [b.id, b.startLine, b.endLine, b.added.length, b.removed.length]), [
    ['B1', 1, 1, 1, 0], ['B2', 3, 4, 2, 1], ['B3', 6, 5, 0, 1], ['B4', 22, 22, 1, 0],
  ])
})
test('zero-context hunk that only removes points after the removed lines', () => {
  assert.deepEqual(parseBlocks(diff('@@ -3,2 +2,0 @@', '-a', '-b')).map((b) => [b.startLine, b.endLine]), [[3, 2]])
})
test('a renamed file with no edits has no blocks', () => assert.deepEqual(parseBlocks('diff --git a/x b/y\nrename from x\nrename to y'), []))
test('numbers each block once, and leaves the diff as it was', () => {
  const n = numberBlocks(MIXED).split('\n')
  assert.deepEqual(n.filter((l) => /^\[B\d+\]$/.test(l)), ['[B1]', '[B2]', '[B3]', '[B4]'])
  assert.equal(n[n.indexOf('[B2]') + 1], '-old(total)')
  assert.equal(n.filter((l) => !/^\[B\d+\]$/.test(l)).join('\n'), MIXED)
})
test('hash ignores where blocks are', () => {
  const at = (n: number) => parseBlocks(diff(`@@ -${n},1 +${n},2 @@`, ' a', '+b'))
  assert.equal(blocksHash(at(1)), blocksHash(at(90)))
  assert.notEqual(blocksHash(at(1)), blocksHash(blocks))
})

test('evidence in added code, ignoring spacing, diff marks and backticks', () => {
  for (const evidence of ['if(!cart.items.length)  return', '+ if (!cart.items.length) return', '`if (!cart.items.length) return`']) {
    const [n] = checkNotes([note({ evidence })], blocks)
    assert.deepEqual([n.line, n.evidence, n.likely], [3, 'if (!cart.items.length) return', false])
  }
})
test('evidence in a line that starts with minus signs', () => {
  assert.equal(checkNotes([note({ blocks: ['B4'], evidence: '--counter' })], blocks)[0].line, 22)
})
test('evidence in removed code points at where it was', () => {
  const [n] = checkNotes([note({ blocks: ['B3'], evidence: 'gone(forever)' })], blocks)
  assert.deepEqual([n.line, n.evidence, n.likely], [6, 'gone(forever)', false])
})
test('missing, trivial, or from another block: a guess', () => {
  for (const evidence of ['', '}', 'nowhere(at, all)', 'gone(forever)']) {
    const [n] = checkNotes([note({ evidence })], blocks)
    assert.deepEqual([n.likely, n.evidence, n.line], [true, undefined, undefined])
  }
})
test('unsure stays a guess even with evidence', () => assert.equal(checkNotes([note({ unsure: true })], blocks)[0].likely, true))
test('unknown blocks are dropped, and notes left with none', () => {
  assert.deepEqual(checkNotes([note({ blocks: ['B2', 'B99'] }), note({ blocks: ['B98'] })], blocks).map((n) => n.blocks), [['B2']])
})
test('the first note keeps a block two notes claim; ids may be sloppy', () => {
  assert.deepEqual(checkNotes([note({ blocks: ['[B2]'] }), note({ blocks: ['b2', '3'] })], blocks).map((n) => n.blocks), [['B2'], ['B3']])
})
test('key behaviors are checked against the whole file', () => {
  const [a, b] = checkPoints([note({ evidence: 'return total' }), note({ evidence: 'return nothing' })], 'fn() {\n  return total\n}')
  assert.deepEqual([a.line, a.likely, b.line, b.likely], [2, false, undefined, true])
})
