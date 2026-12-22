import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDocument } from 'yaml'
import { DEFAULT_YAML, applyConfig, classify, parseConfig } from '../../server/config.ts'

test('default YAML parses with no problems', () => {
  const { config, problems } = parseConfig(DEFAULT_YAML)
  assert.deepEqual(problems, [])
  assert.equal(config.limits.reserve_for_review, 85)
  assert.equal(config.gates.code_review, 'important_only')
  assert.equal(config.importance.default, 'boring')
})

test('first matching rule wins, then default', () => {
  const { config } = parseConfig(`importance:
  - path: "src/billing/**/*.test.*"
    class: boring
  - path: "src/billing/**"
    class: important
  - default: boring
`)
  assert.deepEqual(classify('src/billing/charge.ts', config), { class: 'important', source: 'rule' })
  assert.deepEqual(classify('src/billing/__tests__/charge.test.ts', config), { class: 'boring', source: 'rule' })
  assert.deepEqual(classify('README.md', config), { class: 'boring', source: 'default' })
})

test('"**/auth/**" matches top-level and nested auth folders', () => {
  const { config } = parseConfig('importance:\n  - path: "**/auth/**"\n    class: important\n')
  assert.equal(classify('auth/login.ts', config).class, 'important')
  assert.equal(classify('src/auth/session.ts', config).class, 'important')
})

test('bad values are reported and replaced by defaults', () => {
  const { config, problems } = parseConfig(`agents:
  default: gpt
limits:
  reserve_for_review: 150%
  max_parallel_runs: zero
gates:
  code_review: sometimes
`)
  assert.equal(config.agents.default, 'claude')
  assert.equal(config.limits.reserve_for_review, 85)
  assert.equal(problems.length, 4)
  assert.match(problems.join('\n'), /agents.default/)
})

test('invalid YAML gives a problem, not an exception', () => {
  const { problems } = parseConfig('importance: [\n')
  assert.ok(problems[0].startsWith('YAML:'))
})

test('the SPEC §7 example form (ai_flags after the list) is not valid YAML; the list form is', () => {
  const specForm = 'importance:\n  - path: "src/auth/**"\n    class: important\n  - default: boring\n  ai_flags: true\n'
  assert.ok(parseDocument(specForm).errors.length > 0)
  const { config, problems } = parseConfig('importance:\n  - path: "src/auth/**"\n    class: important\n  - default: boring\n  - ai_flags: false\n')
  assert.deepEqual(problems, [])
  assert.equal(config.importance.ai_flags, false)
})

test('applyConfig keeps comments and only changes what changed', () => {
  const { config } = parseConfig(DEFAULT_YAML)
  config.limits.max_parallel_runs = 4
  config.gates.code_review = 'all'
  config.verify.commands = ['npm test']
  config.importance.rules = [{ path: '**/auth/**', class: 'important' }, { path: 'docs/**', class: 'boring' }]
  const out = applyConfig(DEFAULT_YAML, config)
  assert.match(out, /# background runs stop here/)
  assert.match(out, /max_parallel_runs: 4/)
  assert.match(out, /code_review: all/)
  assert.match(out, /- npm test/)
  const back = parseConfig(out)
  assert.deepEqual(back.problems, [])
  assert.deepEqual(back.config.importance.rules, config.importance.rules)
  assert.equal(back.config.importance.ai_flags, true)
})

test('spec.format: html by default, md when set, saving keeps files that never mention it as they are', () => {
  assert.equal(parseConfig('version: 1\n').config.spec.format, 'html')
  const md = parseConfig('spec: { format: md }\n')
  assert.equal(md.config.spec.format, 'md')
  assert.deepEqual(parseConfig('spec: { format: pdf }\n').problems, ['spec.format: expected one of html, md, got "pdf"'])
  const old = 'version: 1\nagents: { default: claude }\n'
  assert.doesNotMatch(applyConfig(old, parseConfig(old).config), /format/)
  assert.match(applyConfig(old, md.config), /spec:\n {2}format: md/)
})

test('agents: the long form names a model, and saving the form keeps it', () => {
  const text = 'agents:\n  default: claude\n  spec: { use: claude, model: opus } # best\n  fast_model: haiku\nsteps:\n  - name: audit\n    command: npm audit\n'
  const { config, problems } = parseConfig(text)
  assert.deepEqual(problems, [])
  assert.equal(config.agents.spec, 'claude')
  assert.deepEqual(config.models, { spec: 'opus', fast: 'haiku' })
  assert.match(applyConfig(text, config), /spec: \{ use: claude, model: opus \} # best/)
  assert.match(applyConfig(text, config), /command: npm audit/)
  assert.match(applyConfig(text, { ...config, agents: { ...config.agents, spec: 'codex' } }), /spec: codex/)
  assert.match(parseConfig('agents: { spec: { use: claude, model: "--x" } }').problems[0], /agents\.spec\.model/)
  assert.match(parseConfig('agents: { spec: { use: claude, modle: x } }').problems[0], /unknown key modle/)
})

test('steps and skip: defaults and mistakes', () => {
  const ok = parseConfig('steps:\n  - { name: look, prompt: .factory/steps/look.md }\nskip: [spec]\n')
  assert.deepEqual(ok.problems, [])
  assert.deepEqual(JSON.parse(JSON.stringify(ok.config.steps)), [{ name: 'look', after: 'implement', tools: 'read', on_fail: 'implement', prompt: '.factory/steps/look.md' }])
  assert.deepEqual(ok.config.skip, ['spec'])
  const bad = (step: string) => parseConfig(`steps:\n  - ${step}\n`).problems.join('\n')
  assert.match(bad('{ name: a }'), /a prompt or a command/)
  assert.match(bad('{ name: a, prompt: .factory/a.md, command: x }'), /a prompt or a command/)
  assert.match(bad('{ name: a, prompt: ../a.md }'), /under \.factory/)
  assert.match(bad('{ name: a, prompt: .factory/../../a.md }'), /under \.factory/)
  assert.match(bad('{ name: a, command: x, after: verify, tools: edit }'), /can't change files/)
  assert.match(bad('{ name: A b, command: x }'), /lowercase/)
  assert.match(bad('{ name: a, command: x, onfail: ask_me }'), /unknown key onfail/)
  assert.match(parseConfig('skip: [merge]').problems[0], /skip\[0\]/)
})

test('no rule can make the files that steer Factory boring', () => {
  const { config } = parseConfig('importance:\n  - { path: "**", class: boring }\n')
  for (const p of ['factory.yaml', '.factory/prompts/spec.md']) assert.equal(classify(p, config).class, 'important')
  assert.equal(classify('docs/factory.yaml', config).class, 'boring')
})
