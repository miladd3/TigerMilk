// The stages a task goes through (SPEC §5), from tigermilk.yaml: which ones, in which order, on which agent and model.
import * as db from '../shared/db.ts'
import * as prompts from '../shared/prompts.ts'
import * as repos from '../repos/repos.ts'
import { HttpError } from '../repos/repos.ts'
import { choice } from '../agents/model.ts'
import { stepName, taskRow } from './store.ts'
import type { TigerMilkConfig, PipelineStep, ProviderName, RunStage } from '../../shared/types.ts'

/** Refuse to start AI work on a tigermilk.yaml with problems (e.g. verify commands silently ignored). */
export async function assertConfigOk(repoPath: string) {
  const doc = await repos.readConfig(repoPath)
  if (doc.problems.length) throw new HttpError(400, `fix tigermilk.yaml first (Settings): ${doc.problems.join('; ')}`)
}

/** What a task keeps from its start on, so an edit to the pipeline doesn't change the rules halfway. */
const PINNED = ['agents', 'models', 'efforts', 'instructions', 'tools', 'spec', 'steps', 'skip', 'gates', 'verify'] as const

export interface Setup { cfg: TigerMilkConfig; prompts: prompts.PromptSet }

/** Take the repo's pipeline as it is now, at the start of a task and on Retry. */
export async function pinSetup(id: number): Promise<Setup> {
  const path = repos.byId(taskRow(id).repo_id).path
  await assertConfigOk(path)
  const cfg = await repos.config(path)
  const set = prompts.read(path, cfg).set
  db.run('UPDATE tasks SET setup = ? WHERE id = ?', JSON.stringify({ cfg: Object.fromEntries(PINNED.map((k) => [k, cfg[k]])), prompts: set }), id)
  return { cfg, prompts: set }
}

/** The pipeline a task runs on. Limits, importance and git are the repo's current ones. */
export async function setupOf(id: number): Promise<Setup> {
  const t = taskRow(id)
  const path = repos.byId(t.repo_id).path
  const cfg = await repos.config(path)
  if (!t.setup) return { cfg, prompts: prompts.read(path, cfg).set }
  const pinned = JSON.parse(t.setup) as { cfg: Partial<TigerMilkConfig>; prompts: prompts.PromptSet }
  return { cfg: { ...cfg, ...pinned.cfg }, prompts: pinned.prompts }
}

export const stepOf = (cfg: TigerMilkConfig, stage: RunStage): PipelineStep | undefined =>
  stage.startsWith('step:') ? cfg.steps.find((s) => s.name === stepName(stage)) : undefined

/** What runs once the code is written, in order. */
export function afterCode(cfg: TigerMilkConfig): RunStage[] {
  const own = (after: PipelineStep['after']) => cfg.steps.filter((s) => s.after === after).map((s): RunStage => `step:${s.name}`)
  return [...own('implement'), 'verify', ...own('verify')]
}

const roleOf = (stage: RunStage) => (stage === 'spec' || stage === 'implement' ? stage : stage === 'verify' ? 'review' : 'default')

export const providerFor = (cfg: TigerMilkConfig, stage: RunStage): ProviderName => stepOf(cfg, stage)?.agent ?? cfg.agents[roleOf(stage)]

/** The model and effort tigermilk.yaml names for a stage. They belong to the stage's agent: another one gets its own default. */
export function choiceFor(cfg: TigerMilkConfig, stage: RunStage, agent: ProviderName): ReturnType<typeof choice> {
  const step = agent === providerFor(cfg, stage) ? stepOf(cfg, stage) : undefined
  const set = choice(cfg, roleOf(stage), agent)
  return { modelName: step?.model ?? set.modelName, effort: step?.effort ?? set.effort }
}

/** Only commands run in this stage, so it needs no plan. */
export const needsNoAgent = (cfg: TigerMilkConfig, stage: RunStage) => !!stepOf(cfg, stage)?.command || (stage === 'verify' && cfg.skip.includes('ai_review'))

/** What happens after a stage: `wait` = it is the human's turn (or it failed), `fix` = the code goes back to the agent. */
export type Outcome = { then: 'next' } | { then: 'again' } | { then: 'wait' } | { then: 'fix'; what: string; why: string }
