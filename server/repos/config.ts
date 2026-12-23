// factory.yaml (SPEC §7): read, validate and classify files.
import { matchesGlob } from 'node:path'
import { parseDocument } from 'yaml'
import { ALL_TOOLS, SAFE_TOOLS, TOOLS } from '../agents/types.ts'
import type { AgentRole, FactoryConfig, FileClass, ImportanceRule, PipelineStep, ProviderName } from '../../shared/types.ts'

export const DEFAULT_YAML = `version: 1

agents:
  default: claude          # claude | codex
  spec: claude
  implement: claude
  review: claude           # set to codex for a second opinion from a different model
  # discussion: claude     # a new discussion, until you pick another one there
  # explain: claude        # the summary and the notes on the review page
  # Choose a model and how hard it thinks with the long form:
  # implement: { use: claude, model: opus, effort: high }

# Files of this repo that every agent gets as instructions.
# instructions: [CLAUDE.md]

spec:
  format: html             # html (a page with diagrams) | md

limits:
  max_parallel_runs: 2
  reserve_for_review: 85%  # background runs stop here; the rest is for questions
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
  # timeout: 10m           # for each command

git:
  host: github
  branch_prefix: factory/
  # merge_method: merge    # merge | squash | rebase, for pull requests on GitHub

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
#   timeout: 2m            # how long it may take to start

# discussions:
#   helpers: 4               # how many helpers may read along at once; 0 = none

# What Claude may use. Codex has a sandbox of its own instead.
# tools:
#   read: [Read, Grep, Glob]                       # spec, AI review, Ask, steps that read
#   edit: [Read, Grep, Glob, Edit, Write, Bash]    # writing the code, steps that edit
#   discuss: [Read, Grep, Glob, Edit, Write, Bash, WebSearch, WebFetch]
#   helper: [Read, Grep, Glob, WebSearch, WebFetch]

# The words agents get, and the texts of commits and pull requests, are files too:
# https://github.com/miladd3/factory/blob/main/server/prompts/README.md
`

const PROVIDERS = ['claude', 'codex'] as const
const ROLES = ['default', 'spec', 'implement', 'review', 'discussion', 'explain'] as const
const CLASSES = ['important', 'boring'] as const

function defaults(): FactoryConfig {
  return {
    version: 1,
    agents: { default: 'claude', spec: 'claude', implement: 'claude', review: 'claude', discussion: 'claude', explain: 'claude' },
    models: {},
    efforts: {},
    instructions: [],
    tools: { read: TOOLS.read, edit: TOOLS.edit, discuss: TOOLS.discuss, helper: TOOLS.helper },
    discussions: { helpers: 4 },
    steps: [],
    skip: [],
    spec: { format: 'html' },
    limits: { max_parallel_runs: 2, reserve_for_review: 85, max_retries: 3 },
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
    git: { host: 'github', branch_prefix: 'factory/', merge_method: 'merge' },
    preview: { command: null, path: '/' },
  }
}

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

const UNITS = { s: 1000, m: 60_000, h: 3_600_000 }
/** "90s", "10m" or "1h" → ms. At most a day. */
function duration(v: unknown, where: string, problems: string[]): number | undefined {
  if (v === undefined || v === null) return undefined
  const m = typeof v === 'string' ? v.trim().match(/^(\d+)\s*([smh])$/) : null
  const ms = m ? Number(m[1]) * UNITS[m[2] as keyof typeof UNITS] : 0
  if (ms > 0 && ms <= 24 * UNITS.h) return ms
  problems.push(`${where}: expected a time like 90s, 10m or 1h, got ${JSON.stringify(v)}`)
  return undefined
}

function list(v: unknown, where: string, problems: string[], ok: (s: string) => boolean, expected: string): string[] | undefined {
  if (v === undefined || v === null) return undefined
  if (Array.isArray(v) && v.every((s) => typeof s === 'string' && ok(s))) return v
  problems.push(`${where}: expected ${expected}, got ${JSON.stringify(v)}`)
  return undefined
}

/** A section of the file. */
function mapping(v: unknown, where: string, known: string[], problems: string[]): Record<string, unknown> {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) return problems.push(`${where}: expected a mapping with ${known.join(', ')}`), {}
  unknownKeys(v, known, where, problems)
  return v as Record<string, unknown>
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

export function modelName(v: unknown, where: string, problems: string[]): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string' && /^\w[\w.:/[\]-]*$/.test(v)) return v
  problems.push(`${where}: expected a model name like opus, got ${JSON.stringify(v)}`)
  return undefined
}

function effortName(v: unknown, where: string, problems: string[]): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string' && /^[a-z]+$/.test(v)) return v
  problems.push(`${where}: expected an effort like low, medium or high, got ${JSON.stringify(v)}`)
  return undefined
}

function unknownKeys(v: object, known: string[], where: string, problems: string[]) {
  for (const k of Object.keys(v)) if (!known.includes(k)) problems.push(`${where}: unknown key ${k} (${known.join(', ')})`)
}

const STEP_KEYS = ['name', 'after', 'prompt', 'command', 'agent', 'model', 'effort', 'tools', 'on_fail']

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
      effort: effortName(s.effort, `${at}.effort`, problems),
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

  const section = (name: string, known: string[]): any => mapping(r[name], name, known, problems)
  unknownKeys(r, ['version', 'agents', 'instructions', 'spec', 'limits', 'importance', 'gates', 'verify', 'git', 'steps', 'skip', 'preview', 'discussions', 'tools'], 'factory.yaml', problems)

  const a = section('agents', [...ROLES, 'fast_model'])
  // `spec: claude`, or `spec: { use: claude, model: opus, effort: high }`.
  const agent = (k: AgentRole): ProviderName | undefined => {
    const v = a[k]
    if (!v || typeof v !== 'object' || Array.isArray(v)) return oneOf(v, PROVIDERS, `agents.${k}`, problems)
    unknownKeys(v, ['use', 'model', 'effort'], `agents.${k}`, problems)
    const model = modelName(v.model, `agents.${k}.model`, problems)
    if (model) cfg.models[k === 'explain' ? 'fast' : k] = model
    const effort = effortName(v.effort, `agents.${k}.effort`, problems)
    if (effort) cfg.efforts[k] = effort
    return oneOf(v.use, PROVIDERS, `agents.${k}.use`, problems)
  }
  // The older way to say `explain: { use: …, model: haiku }`.
  const fast = modelName(a.fast_model, 'agents.fast_model', problems)
  if (fast) cfg.models.fast = fast
  cfg.agents.default = agent('default') ?? cfg.agents.default
  for (const k of ROLES.slice(1)) cfg.agents[k] = agent(k) ?? (a.default ? cfg.agents.default : cfg.agents[k])

  cfg.instructions = list(r.instructions, 'instructions', problems,
    (p) => !!p && !p.startsWith('/') && !p.split('/').includes('..'), 'a list of files in this repo, like [CLAUDE.md]')?.map((p) => p.replace(/^(\.\/)+/, '')) ?? []
  const t = section('tools', Object.keys(cfg.tools))
  for (const k of ['read', 'edit', 'discuss', 'helper'] as const) {
    // What only reads must stay unable to write: its changes would reach nobody's review.
    const allowed = k === 'read' || k === 'helper' ? SAFE_TOOLS : ALL_TOOLS
    cfg.tools[k] = list(t[k], `tools.${k}`, problems, (x) => allowed.includes(x), `a list with any of ${allowed.join(', ')}`) ?? cfg.tools[k]
  }
  const d = section('discussions', ['helpers'])
  cfg.discussions.helpers = num(d.helpers, 'discussions.helpers', problems, 0, 16) ?? cfg.discussions.helpers

  cfg.steps = steps(r.steps, problems)
  if (r.skip !== undefined && r.skip !== null) {
    if (Array.isArray(r.skip)) cfg.skip = r.skip.map((s: unknown, i: number) => oneOf(s, ['spec', 'ai_review'] as const, `skip[${i}]`, problems)).filter((s) => s !== undefined)
    else problems.push('skip: expected a list, like [spec]')
  }

  cfg.spec.format = oneOf(section('spec', ['format']).format, ['html', 'md'] as const, 'spec.format', problems) ?? cfg.spec.format

  const l = section('limits', ['max_parallel_runs', 'reserve_for_review', 'max_retries', 'on_limit', 'api_key_monthly_cap'])
  cfg.limits.max_parallel_runs = num(l.max_parallel_runs, 'limits.max_parallel_runs', problems, 1, 16) ?? cfg.limits.max_parallel_runs
  cfg.limits.reserve_for_review = percent(l.reserve_for_review, 'limits.reserve_for_review', problems) ?? cfg.limits.reserve_for_review
  // Older files may still have a monthly cap, which does nothing, and on_limit: wait, which is what always happens now.
  if (l.on_limit !== undefined && l.on_limit !== 'wait') problems.push('limits.on_limit: Factory now always waits for the plan limit to reset; remove this line')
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

  const g = section('gates', ['spec_approval', 'code_review', 'merge'])
  cfg.gates.spec_approval = bool(g.spec_approval, 'gates.spec_approval', problems) ?? cfg.gates.spec_approval
  cfg.gates.code_review = oneOf(g.code_review, ['all', 'important_only', 'off'] as const, 'gates.code_review', problems) ?? cfg.gates.code_review
  if (g.merge !== undefined && g.merge !== 'human') problems.push('gates.merge: only "human" is supported')

  const v = section('verify', ['commands', 'timeout'])
  if (v.commands !== undefined) {
    if (Array.isArray(v.commands) && v.commands.every((c: unknown) => typeof c === 'string' && c.trim())) cfg.verify.commands = v.commands
    else problems.push('verify.commands: expected a list of non-empty shell commands')
  }
  cfg.verify.timeout = duration(v.timeout, 'verify.timeout', problems)

  const gi = section('git', ['host', 'branch_prefix', 'merge_method'])
  cfg.git.merge_method = oneOf(gi.merge_method, ['merge', 'squash', 'rebase'] as const, 'git.merge_method', problems) ?? cfg.git.merge_method
  cfg.git.host = oneOf(gi.host, ['github', 'none'] as const, 'git.host', problems) ?? cfg.git.host
  if (gi.branch_prefix !== undefined) {
    if (typeof gi.branch_prefix === 'string' && /^[\w./-]*$/.test(gi.branch_prefix)) cfg.git.branch_prefix = gi.branch_prefix
    else problems.push('git.branch_prefix: letters, digits, "/", ".", "-" and "_" only')
  }

  const pv = section('preview', ['command', 'path', 'timeout'])
  if (typeof pv.command === 'string' && pv.command.trim()) cfg.preview.command = pv.command.trim()
  else if (pv.command !== undefined && pv.command !== null) problems.push('preview.command: expected a shell command')
  if (typeof pv.path === 'string' && pv.path.startsWith('/')) cfg.preview.path = pv.path
  else if (pv.path !== undefined) problems.push('preview.path: expected a path starting with /')
  cfg.preview.timeout = duration(pv.timeout, 'preview.timeout', problems)
  return { config: cfg, problems }
}

export function parseConfig(text: string | null): { config: FactoryConfig; problems: string[] } {
  if (!text) return { config: defaults(), problems: [] }
  const doc = parseDocument(text)
  if (doc.errors.length) return { config: defaults(), problems: doc.errors.map((e) => `YAML: ${e.message.split('\n')[0]}`) }
  return validate(doc.toJS())
}

/** The files that steer Factory itself. */
const STEERING = /^(factory\.yaml$|\.factory\/)/

export function classify(path: string, cfg: FactoryConfig): { class: FileClass; source: 'rule' | 'default' } {
  // No rule can hide a change to the rules.
  if (STEERING.test(path) || cfg.instructions.includes(path)) return { class: 'important', source: 'rule' }
  for (const r of cfg.importance.rules) if (matchesGlob(path, r.path)) return { class: r.class, source: 'rule' }
  return { class: cfg.importance.default, source: 'default' }
}
