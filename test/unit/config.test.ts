import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDocument } from 'yaml'
import { choice } from '../../server/agents/model.ts'
import { DEFAULT_YAML, classify, parseConfig } from '../../server/repos/config.ts'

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

test('on_limit: older files that wait still work; the removed modes are reported', () => {
  assert.deepEqual(parseConfig('limits: { on_limit: wait, api_key_monthly_cap: 20 }\n').problems, [])
  for (const mode of ['switch_agent', 'api_key']) assert.match(parseConfig(`limits: { on_limit: ${mode} }\n`).problems[0], /limits\.on_limit/)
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

test('spec.format: html by default, md when set', () => {
  assert.equal(parseConfig('version: 1\n').config.spec.format, 'html')
  const md = parseConfig('spec: { format: md }\n')
  assert.equal(md.config.spec.format, 'md')
  assert.deepEqual(parseConfig('spec: { format: pdf }\n').problems, ['spec.format: expected one of html, md, got "pdf"'])
})

test('agents: the long form names a model', () => {
  const text = 'agents:\n  default: claude\n  spec: { use: claude, model: opus } # best\n  fast_model: haiku\nsteps:\n  - name: audit\n    command: npm audit\n'
  const { config, problems } = parseConfig(text)
  assert.deepEqual(problems, [])
  assert.equal(config.agents.spec, 'claude')
  assert.deepEqual(config.models, { spec: 'opus', fast: 'haiku' })
  assert.match(parseConfig('agents: { spec: { use: claude, model: "--x" } }').problems[0], /agents\.spec\.model/)
  assert.match(parseConfig('agents: { spec: { use: claude, modle: x } }').problems[0], /unknown key modle/)
})

test('steps and skip: defaults and mistakes', () => {
  const ok = parseConfig('steps:\n  - { name: look, prompt: .tigermilk/steps/look.md }\nskip: [spec]\n')
  assert.deepEqual(ok.problems, [])
  assert.deepEqual(JSON.parse(JSON.stringify(ok.config.steps)), [{ name: 'look', after: 'implement', tools: 'read', on_fail: 'implement', prompt: '.tigermilk/steps/look.md' }])
  assert.deepEqual(ok.config.skip, ['spec'])
  const bad = (step: string) => parseConfig(`steps:\n  - ${step}\n`).problems.join('\n')
  assert.match(bad('{ name: a }'), /a prompt or a command/)
  assert.match(bad('{ name: a, prompt: .tigermilk/a.md, command: x }'), /a prompt or a command/)
  assert.match(bad('{ name: a, prompt: ../a.md }'), /under \.tigermilk/)
  assert.match(bad('{ name: a, prompt: .tigermilk/../../a.md }'), /under \.tigermilk/)
  assert.match(bad('{ name: a, command: x, after: verify, tools: edit }'), /can't change files/)
  assert.match(bad('{ name: A b, command: x }'), /lowercase/)
  assert.match(bad('{ name: a, command: x, onfail: ask_me }'), /unknown key onfail/)
  assert.match(parseConfig('skip: [merge]').problems[0], /skip\[0\]/)
})

test('no rule can make the files that steer TigerMilk boring', () => {
  const { config } = parseConfig('importance:\n  - { path: "**", class: boring }\n')
  for (const p of ['tigermilk.yaml', '.tigermilk/prompts/spec.md']) assert.equal(classify(p, config).class, 'important')
  assert.equal(classify('docs/tigermilk.yaml', config).class, 'boring')
})

test('every option that is only a comment in the default file works when it is used, with the default value', () => {
  const on = DEFAULT_YAML.replace(/^(\s*)# (?=(discussion|explain|timeout|merge_method|instructions|discussions|tools):|  (subagents|read|edit|discuss|subagent):)/gm, '$1')
  const { config, problems } = parseConfig(on)
  assert.deepEqual(problems, [])
  const plain = parseConfig(DEFAULT_YAML).config
  assert.deepEqual([config.tools, config.discussions, config.agents, config.git], [plain.tools, plain.discussions, plain.agents, plain.git])
  assert.deepEqual([config.instructions, config.verify.timeout], [['CLAUDE.md'], 600_000])
})

test('agents: effort, and one for discussions and for the explanations', () => {
  const { config, problems } = parseConfig('agents: { default: codex, implement: { use: claude, model: opus, effort: high }, explain: { use: claude, model: sonnet } }')
  assert.deepEqual(problems, [])
  assert.deepEqual([config.agents.discussion, config.agents.explain], ['codex', 'claude'])
  assert.deepEqual([config.models, config.efforts], [{ implement: 'opus', fast: 'sonnet' }, { implement: 'high' }])
  assert.deepEqual(choice(config, 'implement', 'claude'), { modelName: 'opus', effort: 'high' })
  assert.deepEqual(choice(config, 'implement', 'codex'), { modelName: undefined, effort: undefined })
})

test('mistakes in the newer sections are reported, and so are names that do not exist', () => {
  const wrong = (yaml: string) => parseConfig(yaml).problems.join('\n')
  assert.match(wrong('tools: { read: [Read, Bash] }'), /tools\.read: expected a list with any of Read, Grep, Glob, WebSearch, WebFetch/)
  assert.match(wrong('tools: { subagent: [Write] }'), /tools\.subagent/)
  assert.match(wrong('verify: { timeout: 10 }'), /verify\.timeout: expected a time like 90s/)
  assert.match(wrong('instructions: [../secret.md]'), /instructions: expected a list of files in this repo/)
  assert.match(wrong('instructions: CLAUDE.md'), /instructions: expected a list/)
  assert.match(wrong('git: { merge_method: fast }'), /git\.merge_method/)
  assert.match(wrong('discussions: { subagents: 99 }'), /discussions\.subagents/)
  assert.match(wrong('agents: { spec: { use: claude, effort: --x } }'), /agents\.spec\.effort/)
  assert.match(wrong('instruction: [CLAUDE.md]'), /tigermilk\.yaml: unknown key instruction/)
  assert.match(wrong('verify: { timout: 10m }'), /verify: unknown key timout/)
})

test('a file named under instructions is always important', () => {
  const { config } = parseConfig('instructions: [./CLAUDE.md]\n')
  assert.equal(classify('CLAUDE.md', config).class, 'important')
})
