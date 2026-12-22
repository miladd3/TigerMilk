// The stages after Build: the verify commands with the AI review, and the repo's own steps.
import * as db from '../shared/db.ts'
import * as prompts from '../shared/prompts.ts'
import * as git from '../shared/git.ts'
import { notify } from '../shared/events.ts'
import { sh } from '../shared/shell.ts'
import { callAgent } from './call-agent.ts'
import { taskText, specText } from './spec.ts'
import { type Outcome, type Setup, stepOf } from './stages.ts'
import { taskRow, runRow, setState, patchRun, log, stepName } from './store.ts'
import { committed, revertLocked } from './worktree.ts'
import type { VerifyReport, VerifyResult } from '../../shared/types.ts'

const REVIEW_SCHEMA = {
  type: 'object', required: ['pass', 'summary', 'issues'],
  properties: {
    pass: { type: 'boolean' },
    summary: { type: 'string' },
    issues: { type: 'array', items: { type: 'object', required: ['file', 'severity', 'text'],
      properties: { file: { type: 'string' }, line: { type: 'number' }, severity: { type: 'string', enum: ['blocker', 'minor'] }, text: { type: 'string' } } } },
  },
}

interface Verdict { pass: boolean; summary: string; issues: { file: string; line?: number; severity: 'blocker' | 'minor'; text: string }[] }

/** Validate at the boundary: what a reviewing agent answered. */
function verdict(d: any, who: string): Verdict {
  if (!d || typeof d.pass !== 'boolean') throw new Error(`${who} returned an invalid answer`)
  return { pass: d.pass, summary: String(d.summary ?? ''), issues: (Array.isArray(d.issues) ? d.issues : []).filter((i: any) => i && i.text) }
}

const issueText = (i: Verdict['issues'][number]) => `${i.file}${i.line ? `:${i.line}` : ''}: ${i.text}`

/** The verify commands, then the AI review. */
export async function runVerify(runId: number, { cfg, prompts: set }: Setup, signal: AbortSignal): Promise<Outcome> {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  const wt = t.worktree!
  const commands: VerifyResult[] = []
  for (const c of cfg.verify.commands) {
    log(runId, 'tool', `$ ${c}`)
    const res = await sh(c, wt, signal)
    if (signal.aborted) throw new Error('cancelled')
    log(runId, res.ok ? 'text' : 'error', `${res.ok ? 'passed' : `failed (exit ${res.exitCode})`}: ${c}`)
    commands.push(res)
    if (!res.ok) break
  }
  let ai: VerifyReport['ai']
  const skipAi = cfg.skip.includes('ai_review')
  if (!skipAi && commands.every((c) => c.ok)) {
    const diff = await git.unifiedDiff(wt, t.base, 'HEAD')
    const res = await callAgent(r, cfg, signal, {
      cwd: wt, tools: 'read', schema: REVIEW_SCHEMA,
      ...prompts.fill(set, 'ai-review', { spec: specText(t.id) ?? taskText(t), diff: diff.slice(0, 120_000) }),
    })
    if (signal.aborted) throw new Error('cancelled')
    ai = { provider: r.agent, ...verdict(res.data, 'the review agent') }
    patchRun(runId, { tokens: r.tokens + res.tokens, cost_usd: r.cost_usd + res.costUsd, session_id: res.sessionId })
  }
  const report: VerifyReport = { at: db.now(), commands, ai, ok: commands.every((c) => c.ok) && (skipAi || (ai?.pass ?? false)) }
  db.run('INSERT OR REPLACE INTO verify_reports (task_id, report) VALUES (?, ?)', t.id, JSON.stringify(report))
  patchRun(runId, { status: 'done', finished_at: db.now() })

  if (!report.ok) {
    const failed = commands.find((c) => !c.ok)
    const why = failed
      ? `Check failed: \`${failed.command}\` (exit ${failed.exitCode}). Output:\n${failed.output.slice(-3000)}`
      : `AI review found blockers: ${ai!.summary}\n${ai!.issues.filter((i) => i.severity === 'blocker').map(issueText).join('\n')}`
    return { then: 'fix', what: 'Verify', why }
  }
  return { then: 'next' }
}

/** One of the repo's own steps: its command, or an agent with its instructions. */
export async function runOwnStep(runId: number, { cfg, prompts: set }: Setup, signal: AbortSignal): Promise<Outcome> {
  const r = runRow(runId)
  const t = taskRow(r.task_id)
  const wt = t.worktree!
  const step = stepOf(cfg, r.stage)
  if (!step) throw new Error(`factory.yaml has no step ${stepName(r.stage)}`)
  let found: Verdict
  if (step.command) {
    log(runId, 'tool', `$ ${step.command}`)
    const res = await sh(step.command, wt, signal)
    if (signal.aborted) throw new Error('cancelled')
    log(runId, res.ok ? 'text' : 'error', `${res.ok ? 'passed' : `failed (exit ${res.exitCode})`}: ${step.command}`)
    found = { pass: res.ok, summary: res.ok ? '' : `\`${step.command}\` failed (exit ${res.exitCode}).${res.output.trim() ? ` Output:\n${res.output.trim().slice(-3000)}` : ''}`, issues: [] }
  } else {
    const diff = await git.unifiedDiff(wt, t.base, 'HEAD')
    const res = await callAgent(r, cfg, signal, {
      cwd: wt, tools: step.tools, schema: REVIEW_SCHEMA,
      ...prompts.fill(set, 'step', {
        name: step.name, instructions: set.steps[step.name] ?? '', spec: specText(t.id) ?? taskText(t), diff: diff.slice(0, 120_000),
        may_edit: step.tools === 'edit' ? 'You may change files; Factory commits them.' : 'Only read: do not change files.',
      }),
    })
    if (signal.aborted) throw new Error('cancelled')
    patchRun(runId, { tokens: r.tokens + res.tokens, cost_usd: r.cost_usd + res.costUsd, session_id: res.sessionId })
    found = verdict(res.data, `the step ${step.name}`)
    log(runId, 'text', [`${found.pass ? '✓' : '✗'} ${found.summary}`, ...found.issues.map((i) => `- ${issueText(i)}`)].join('\n'))
  }
  if (step.tools === 'edit') {
    await revertLocked(runId, t)
    const sha = await git.commitAll(wt, `${step.name}: ${t.title}\n\nFactory task #${t.id}`)
    if (sha) committed(runId, sha)
  } else {
    // Everything was committed before the step: what is left over now is not part of the change.
    await git.git(wt, ['reset', '-q', '--hard'])
    await git.git(wt, ['clean', '-fdq'])
  }
  patchRun(runId, { status: 'done', finished_at: db.now() })
  if (found.pass) return { then: 'next' }
  const why = `The step "${step.name}" found something: ${found.summary}${found.issues.map((i) => `\n- ${issueText(i)}`).join('')}`
  if (step.on_fail === 'implement') return { then: 'fix', what: `Step ${step.name}`, why }
  setState(t.id, 'blocked', { question: why, blocked_step: r.stage })
  notify('A step needs you', `#${t.id} ${t.title}: ${step.name}`, t.id)
  return { then: 'wait' }
}
