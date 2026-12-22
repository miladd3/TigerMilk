// factory.yaml (SPEC §7): read, validate, classify files, and write edits back keeping comments.
import { matchesGlob } from 'node:path'
import { isMap, isSeq, parseDocument, YAMLSeq, type Document } from 'yaml'
import type { FactoryConfig, FileClass, ImportanceRule, PipelineStep, ProviderName } from '../shared/types.ts'

export const DEFAULT_YAML = `version: 1

agents:
  default: claude          # claude | codex
  spec: claude
  implement: claude
  review: claude           # set to codex for a second opinion from a different model
  # Choose a model with the long form:  spec: { use: claude, model: opus }
  # fast_model: haiku      # for labels and the overview on the review page

spec:
  format: html             # html (a page with diagrams) | md

limits:
  max_parallel_runs: 2
  reserve_for_review: 85%  # background runs stop here; the rest is for hover/ask/flow
  on_limit: wait           # wait | switch_agent | api_key
  api_key_monthly_cap: 20  # USD, only used when on_limit: api_key
  max_retries: 3           # for real errors; limit pauses don't count

importance:                # first matching rule wins
  - path: "**/auth/**"
    class: important
  - path: "**/billing/**"
    class: important
  - path: "**/migrations/**"
    class: important
  - path: "**/*.test.*"
    class: boring
  - path: "**/generated/**"
    class: boring
  - default: boring
  - ai_flags: true         # AI may raise a boring file to important (e.g. public API change)

gates:
  spec_approval: true
  code_review: important_only   # all | important_only | off
  merge: human

verify:
  commands: []

git:
  host: github
  branch_prefix: factory/

# Your own steps, after implement or after verify. Prompts are Markdown files in this repo.
# steps:
#   - name: security-check
#     after: implement
#     prompt: .factory/steps/security-check.md   # or  command: npm audit
#     tools: read            # read | edit
#     on_fail: implement     # implement | ask_me
# skip: [spec]               # spec, ai_review

# Try a task's change in the browser: run from its worktree, with PORT set to a free port.
# preview:
#   command: npm run dev -- --port $PORT --host 0.0.0.0
#   path: /
`

const PROVIDERS = ['claude', 'codex'] as const
const CLASSES = ['important', 'boring'] as const

function defaults(): FactoryConfig {
  return {
    version: 1,
    agents: { default: 'claude', spec: 'claude', implement: 'claude', review: 'claude' },
    models: {},
    steps: [],
    skip: [],
    spec: { format: 'html' },
    limits: { max_parallel_runs: 2, reserve_for_review: 85, on_limit: 'wait', api_key_monthly_cap: 20, max_retries: 3 },
    importance: {
      rules: [
        { path: '**/auth/**', class: 'important' },
        { path: '**/billing/**', class: 'important' },
        { path: '**/migrations/**', class: 'important' },
        { path: '**/*.test.*', class: 'boring' },
        { path: '**/generated/**', class: 'boring' },
      ],
      default: 'boring',
      ai_flags: true,
    },
    gates: { spec_approval: true, code_review: 'important_only', merge: 'human' },
    verify: { commands: [] },
    git: { host: 'github', branch_prefix: 'factory/' },
    preview: { command: null, path: '/' },
  }
}

export const DEFAULT_CONFIG: FactoryConfig = defaults()

function oneOf<T extends string>(v: unknown, allowed: readonly T[], where: string, problems: string[]): T | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T
  problems.push(`${where}: expected one of ${allowed.join(', ')}, got ${JSON.stringify(v)}`)
  return undefined
}

function num(v: unknown, where: string, problems: string[], min: number, max: number): number | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) return v
  problems.push(`${where}: expected a number from ${min} to ${max}, got ${JSON.stringify(v)}`)
  return undefined
}

/** "85%", 85 or 0.85 → 85. */
function percent(v: unknown, where: string, problems: string[]): number | undefined {
  if (v === undefined) return undefined
  const n = typeof v === 'string' && /^\s*\d+(\.\d+)?\s*%\s*$/.test(v) ? parseFloat(v) : typeof v === 'number' ? (v <= 1 ? v * 100 : v) : NaN
  if (Number.isFinite(n) && n >= 0 && n <= 100) return n
  problems.push(`${where}: expected a percentage like 85%, got ${JSON.stringify(v)}`)
  return undefined
}

function bool(v: unknown, where: string, problems: string[]): boolean | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'boolean') return v
  problems.push(`${where}: expected true or false, got ${JSON.stringify(v)}`)
  return undefined
}

function modelName(v: unknown, where: string, problems: string[]): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string' && /^\w[\w.:/[\]-]*$/.test(v)) return v
  problems.push(`${where}: expected a model name like opus, got ${JSON.stringify(v)}`)
  return undefined
}

function unknownKeys(v: object, known: string[], where: string, problems: string[]) {
  for (const k of Object.keys(v)) if (!known.includes(k)) problems.push(`${where}: unknown key ${k} (${known.join(', ')})`)
}

const STEP_KEYS = ['name', 'after', 'prompt', 'command', 'agent', 'model', 'tools', 'on_fail']

function steps(raw: unknown, problems: string[]): PipelineStep[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) return problems.push('steps: expected a list of steps'), []
  const out: PipelineStep[] = []
  raw.forEach((s: Record<string, unknown>, i) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return void problems.push(`steps[${i}]: expected a mapping`)
    const name = typeof s.name === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(s.name) ? s.name : undefined
    if (!name) return void problems.push(`steps[${i}].name: expected lowercase letters, digits and "-", got ${JSON.stringify(s.name)}`)
    const at = `steps.${name}`
    const before = problems.length
    if (out.some((o) => o.name === name)) problems.push(`${at}: two steps have this name`)
    unknownKeys(s, STEP_KEYS, at, problems)
    const step: PipelineStep = {
      name,
      after: oneOf(s.after, ['implement', 'verify'] as const, `${at}.after`, problems) ?? 'implement',
      tools: oneOf(s.tools, ['read', 'edit'] as const, `${at}.tools`, problems) ?? 'read',
      on_fail: oneOf(s.on_fail, ['implement', 'ask_me'] as const, `${at}.on_fail`, problems) ?? 'implement',
      agent: oneOf(s.agent, PROVIDERS, `${at}.agent`, problems),
      model: modelName(s.model, `${at}.model`, problems),
    }
    if (!s.prompt === !s.command) problems.push(`${at}: give it a prompt or a command`)
    else if (s.command) {
      if (typeof s.command === 'string' && s.command.trim()) step.command = s.command.trim()
      else problems.push(`${at}.command: expected a shell command`)
    } else if (typeof s.prompt === 'string' && /^\.factory\/[\w./-]+\.md$/.test(s.prompt) && !s.prompt.split('/').includes('..')) step.prompt = s.prompt
    else problems.push(`${at}.prompt: expected a Markdown file under .factory/, like .factory/steps/${name}.md`)
    if (step.after === 'verify' && step.tools === 'edit') problems.push(`${at}: a step after verify can't change files, because the checks have already run (use after: implement)`)
    if (problems.length === before) out.push(step)
  })
  return out
}

/** Validate a parsed YAML object. Unknown or bad values are reported and replaced by defaults. */
export function validate(raw: unknown): { config: FactoryConfig; problems: string[] } {
  const problems: string[] = []
  const cfg = defaults()
  if (raw == null) return { config: cfg, problems }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { config: cfg, problems: ['factory.yaml must be a mapping'] }
  const r = raw as Record<string, any>
  if (r.version !== undefined && r.version !== 1) problems.push(`version: only version 1 is supported`)

  const a = r.agents ?? {}
  // `spec: claude`, or `spec: { use: claude, model: opus }`.
  const agent = (k: 'default' | 'spec' | 'implement' | 'review'): ProviderName | undefined => {
    const v = a[k]
    if (!v || typeof v !== 'object' || Array.isArray(v)) return oneOf(v, PROVIDERS, `agents.${k}`, problems)
    unknownKeys(v, ['use', 'model'], `agents.${k}`, problems)
    const model = modelName(v.model, `agents.${k}.model`, problems)
    if (model) cfg.models[k] = model
    return oneOf(v.use, PROVIDERS, `agents.${k}.use`, problems)
  }
  cfg.agents.default = agent('default') ?? cfg.agents.default
  for (const k of ['spec', 'implement', 'review'] as const) cfg.agents[k] = agent(k) ?? (a.default ? cfg.agents.default : cfg.agents[k])
  const fast = modelName(a.fast_model, 'agents.fast_model', problems)
  if (fast) cfg.models.fast = fast

  cfg.steps = steps(r.steps, problems)
  if (r.skip !== undefined && r.skip !== null) {
    if (Array.isArray(r.skip)) cfg.skip = r.skip.map((s: unknown, i: number) => oneOf(s, ['spec', 'ai_review'] as const, `skip[${i}]`, problems)).filter((s) => s !== undefined)
    else problems.push('skip: expected a list, like [spec]')
  }

  const sp = r.spec ?? {}
  if (typeof sp !== 'object' || Array.isArray(sp)) problems.push('spec: expected a mapping with format')
  else cfg.spec.format = oneOf(sp.format, ['html', 'md'] as const, 'spec.format', problems) ?? cfg.spec.format

  const l = r.limits ?? {}
  cfg.limits.max_parallel_runs = num(l.max_parallel_runs, 'limits.max_parallel_runs', problems, 1, 16) ?? cfg.limits.max_parallel_runs
  cfg.limits.reserve_for_review = percent(l.reserve_for_review, 'limits.reserve_for_review', problems) ?? cfg.limits.reserve_for_review
  cfg.limits.on_limit = oneOf(l.on_limit, ['wait', 'switch_agent', 'api_key'] as const, 'limits.on_limit', problems) ?? cfg.limits.on_limit
  cfg.limits.api_key_monthly_cap = num(l.api_key_monthly_cap, 'limits.api_key_monthly_cap', problems, 0, 100_000) ?? cfg.limits.api_key_monthly_cap
  cfg.limits.max_retries = num(l.max_retries, 'limits.max_retries', problems, 0, 20) ?? cfg.limits.max_retries

  if (r.importance !== undefined) {
    // List form (SPEC §7): rules, then `- default: …` and `- ai_flags: …` items.
    // A mapping form { rules, default, ai_flags } is accepted too.
    const list: unknown[] = Array.isArray(r.importance)
      ? r.importance
      : typeof r.importance === 'object' && r.importance
        ? [...(r.importance.rules ?? []), { default: r.importance.default }, { ai_flags: r.importance.ai_flags }]
        : (problems.push('importance: expected a list of rules'), [])
    const rules: ImportanceRule[] = []
    list.forEach((item, i) => {
      if (!item || typeof item !== 'object') return void problems.push(`importance[${i}]: expected a mapping`)
      const it = item as Record<string, unknown>
      if ('path' in it) {
        const cls = oneOf(it.class, CLASSES, `importance[${i}].class`, problems)
        if (typeof it.path !== 'string' || !it.path) problems.push(`importance[${i}].path: expected a glob`)
        else if (cls) rules.push({ path: it.path, class: cls })
      }
      if ('default' in it && it.default !== undefined) cfg.importance.default = oneOf(it.default, CLASSES, 'importance default', problems) ?? cfg.importance.default
      if ('ai_flags' in it && it.ai_flags !== undefined) cfg.importance.ai_flags = bool(it.ai_flags, 'importance ai_flags', problems) ?? cfg.importance.ai_flags
    })
    cfg.importance.rules = rules
  }

  const g = r.gates ?? {}
  cfg.gates.spec_approval = bool(g.spec_approval, 'gates.spec_approval', problems) ?? cfg.gates.spec_approval
  cfg.gates.code_review = oneOf(g.code_review, ['all', 'important_only', 'off'] as const, 'gates.code_review', problems) ?? cfg.gates.code_review
  if (g.merge !== undefined && g.merge !== 'human') problems.push('gates.merge: only "human" is supported')

  const v = r.verify ?? {}
  if (v.commands !== undefined) {
    if (Array.isArray(v.commands) && v.commands.every((c: unknown) => typeof c === 'string' && c.trim())) cfg.verify.commands = v.commands
    else problems.push('verify.commands: expected a list of non-empty shell commands')
  }

  const gi = r.git ?? {}
  cfg.git.host = oneOf(gi.host, ['github', 'none'] as const, 'git.host', problems) ?? cfg.git.host
  if (gi.branch_prefix !== undefined) {
    if (typeof gi.branch_prefix === 'string' && /^[\w./-]*$/.test(gi.branch_prefix)) cfg.git.branch_prefix = gi.branch_prefix
    else problems.push('git.branch_prefix: letters, digits, "/", ".", "-" and "_" only')
  }

  const pv = r.preview
  if (pv !== undefined && pv !== null) {
    if (typeof pv !== 'object' || Array.isArray(pv)) problems.push('preview: expected a mapping with command and path')
    else {
      if (pv.command !== undefined && pv.command !== null) {
        if (typeof pv.command === 'string' && pv.command.trim()) cfg.preview.command = pv.command.trim()
        else problems.push('preview.command: expected a shell command')
      }
      if (pv.path !== undefined) {
        if (typeof pv.path === 'string' && pv.path.startsWith('/')) cfg.preview.path = pv.path
        else problems.push('preview.path: expected a path starting with /')
      }
    }
  }
  return { config: cfg, problems }
}

export function parseConfig(text: string | null): { config: FactoryConfig; problems: string[] } {
  if (!text) return { config: defaults(), problems: [] }
  const doc = parseDocument(text)
  if (doc.errors.length) return { config: defaults(), problems: doc.errors.map((e) => `YAML: ${e.message.split('\n')[0]}`) }
  return validate(doc.toJS())
}

/**
 * Write a config (from the form editor) into existing YAML text, keeping comments and key order where
 * the shape is unchanged. Returns the new text.
 */
export function applyConfig(text: string, cfg: FactoryConfig): string {
  const doc: Document = parseDocument(text || DEFAULT_YAML)
  if (doc.errors.length || !isMap(doc.contents)) return stringifyFresh(cfg)
  const set = (path: (string | number)[], value: unknown) => {
    if (doc.getIn(path) !== value) doc.setIn(path, value)
  }
  set(['version'], 1)
  for (const k of ['default', 'spec', 'implement', 'review'] as const) {
    // The long form keeps its model, unless the agent changes: a model belongs to its agent.
    if (!isMap(doc.getIn(['agents', k])) || cfg.agents[k] !== parseConfig(text).config.agents[k]) set(['agents', k], cfg.agents[k])
  }
  // Only written when it says something new, so saving the form leaves older files alone.
  if (doc.hasIn(['spec', 'format']) || cfg.spec.format !== 'html') set(['spec', 'format'], cfg.spec.format)
  set(['limits', 'max_parallel_runs'], cfg.limits.max_parallel_runs)
  set(['limits', 'reserve_for_review'], `${cfg.limits.reserve_for_review}%`)
  set(['limits', 'on_limit'], cfg.limits.on_limit)
  set(['limits', 'api_key_monthly_cap'], cfg.limits.api_key_monthly_cap)
  set(['limits', 'max_retries'], cfg.limits.max_retries)
  set(['gates', 'spec_approval'], cfg.gates.spec_approval)
  set(['gates', 'code_review'], cfg.gates.code_review)
  set(['gates', 'merge'], 'human')
  set(['git', 'host'], cfg.git.host)
  set(['git', 'branch_prefix'], cfg.git.branch_prefix)

  const commands = doc.createNode(cfg.verify.commands) as YAMLSeq
  if (cfg.verify.commands.length === 0) commands.flow = true
  doc.setIn(['verify', 'commands'], commands)

  // Importance: rebuild the list, keeping comments of rules whose path is unchanged.
  const old = doc.getIn(['importance'])
  const oldItems = isSeq(old) ? (old.items as any[]) : []
  const findOld = (pred: (js: Record<string, unknown>) => boolean) =>
    oldItems.find((n) => isMap(n) && pred(n.toJSON() as Record<string, unknown>))
  const seq = new YAMLSeq()
  for (const r of cfg.importance.rules) {
    const prev = findOld((js) => js.path === r.path)
    if (prev) {
      prev.set('class', r.class)
      seq.items.push(prev)
    } else seq.items.push(doc.createNode({ path: r.path, class: r.class }))
  }
  const def = findOld((js) => 'default' in js)
  if (def) def.set('default', cfg.importance.default)
  seq.items.push(def ?? doc.createNode({ default: cfg.importance.default }))
  const flags = findOld((js) => 'ai_flags' in js)
  if (flags) flags.set('ai_flags', cfg.importance.ai_flags)
  seq.items.push(flags ?? doc.createNode({ ai_flags: cfg.importance.ai_flags }))
  if (isSeq(old)) seq.commentBefore = old.commentBefore
  doc.setIn(['importance'], seq)
  return doc.toString()
}

function stringifyFresh(cfg: FactoryConfig): string {
  return applyConfig(DEFAULT_YAML, cfg)
}

/** The files that steer Factory itself. */
const STEERING = /^(factory\.yaml$|\.factory\/)/

export function classify(path: string, cfg: FactoryConfig): { class: FileClass; source: 'rule' | 'default' } {
  // No rule can hide a change to the rules.
  if (STEERING.test(path)) return { class: 'important', source: 'rule' }
  for (const r of cfg.importance.rules) if (matchesGlob(path, r.path)) return { class: r.class, source: 'rule' }
  return { class: cfg.importance.default, source: 'default' }
}
