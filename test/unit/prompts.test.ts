import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS, PROMPTS, check, fill, read, render, type PromptId } from '../../server/shared/prompts.ts'
import { ROOT, writeFiles } from '../helpers.ts'

const ids = Object.keys(PROMPTS) as PromptId[]
const none = { own: {}, steps: {} }

test('every default prompt is valid, and the README lists it with its names', () => {
  const readme = readFileSync(join(ROOT, 'server/prompts/README.md'), 'utf8')
  assert.deepEqual(readdirSync(join(ROOT, 'server/prompts')).filter((f) => f !== 'README.md').sort(), ids.map((i) => `${i}.md`).sort())
  for (const id of ids) {
    assert.deepEqual(check(id, DEFAULTS[id]), [], id)
    const names = readme.match(new RegExp(`^\\| \\[\`${id}\\.md\`\\].*\\| (.*)\\|$`, 'm'))?.[1].trim()
    const def = PROMPTS[id] as { needs: string[]; may?: string[] }
    assert.equal(names, [...def.needs.map((n) => `**${n}**`), ...(def.may ?? [])].join(', '), id)
  }
})

test('render: empty lines go, values are put in once and as they are', () => {
  assert.equal(render('A\n\n{{x}}\n\n{{y}}\n\nB {{y}}.', { x: '', y: 'has {{x}} and $& and\n\n\n\ngaps' }),
    'A\n\nhas {{x}} and $& and\n\n\n\ngaps\n\nB has {{x}} and $& and\n\n\n\ngaps.')
})

test('fill: role and message are split at the first ---', () => {
  const r = fill({ ...none, own: { 'ai-review': 'Role\n---\n{{spec}}\n---\n{{diff}}' } }, 'ai-review', { spec: 'S', diff: 'D' })
  assert.deepEqual(r, { system: 'Role', prompt: 'S\n---\nD' })
  assert.equal(fill(none, 'overview', { files: 'f', diff: 'd' }).system, undefined)
})

test('a repo replaces a prompt; mistakes are reported and the default stays', () => {
  const repo = mkdtempSync(join(tmpdir(), 'prompts-'))
  assert.deepEqual(read(repo), { set: none, problems: [] })
  writeFiles(repo, {
    '.tigermilk/prompts/why.md': 'Why {{file}}? {{diff}}\r\n',
    '.tigermilk/prompts/labels.md': 'A prompt Tigermilk no longer has: {{symbols}}',
    '.tigermilk/prompts/ai-review.md': '{{spec}} {{dif}}',
    '.tigermilk/prompts/speck.md': 'x',
    '.tigermilk/prompts/README.md': 'ours',
    '.tigermilk/steps/a.md': 'Look.\n',
    'CLAUDE.md': 'We use Vue.\n',
  })
  const outside = join(mkdtempSync(join(tmpdir(), 'outside-')), 'secret')
  writeFileSync(outside, 'secret')
  symlinkSync(outside, join(repo, '.tigermilk/prompts/discussion.md'))
  const step = { name: 'a', after: 'implement', tools: 'read', on_fail: 'implement' } as const
  const { set, problems } = read(repo, {
    steps: [{ ...step, prompt: '.tigermilk/steps/a.md' }, { ...step, name: 'b', prompt: '.tigermilk/steps/b.md' }],
    instructions: ['CLAUDE.md', 'docs/none.md'],
  })
  assert.deepEqual(set, { own: { why: 'Why {{file}}? {{diff}}\n' }, steps: { a: 'Look.' }, instructions: 'CLAUDE.md:\nWe use Vue.' })
  assert.match(fill(set, 'ai-review').system!, /^You review a change[\s\S]*\n\nThe owner's instructions for this repository:\n\nCLAUDE\.md:\nWe use Vue\.$/)
  const all = problems.join('\n')
  assert.match(all, /ai-review\.md: a line with only ---/)
  assert.match(all, /ai-review\.md: \{\{diff\}\} is missing/)
  assert.match(all, /ai-review\.md: \{\{dif\}\} is not a name this prompt knows \(spec, diff\)/)
  assert.match(all, /speck\.md: there is no prompt with this name/)
  assert.match(all, /discussion\.md: can't be read/)
  assert.match(all, /steps\.b: \.tigermilk\/steps\/b\.md does not exist/)
  assert.match(all, /instructions: docs\/none\.md does not exist/)
  assert.equal(problems.length, 7)
})
