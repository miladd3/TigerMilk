// The stages a task goes through (SPEC §5), from factory.yaml: which ones, in which order, on which agent and model.
import * as db from '../shared/db.ts'
import * as prompts from '../shared/prompts.ts'
import * as repos from '../repos/repos.ts'
import { HttpError } from '../repos/repos.ts'
import { defaultModel } from '../agents/model.ts'
import { stepName, taskRow } from './store.ts'
import type { FactoryConfig, PipelineStep, ProviderName, RunStage } from '../../shared/types.ts'

/** Refuse to start AI work on a factory.yaml with problems (e.g. verify commands silently ignored). */
export async function assertConfigOk(repoPath: string) {
  const doc = await repos.readConfig(repoPath)
  if (doc.problems.length) throw new HttpError(400, `fix factory.yaml first (Settings): ${doc.problems.join('; ')}`)
}

/** What a task keeps from its start on, so an edit to the pipeline doesn't change the rules halfway. */
const PINNED = ['agents', 'models', 'spec', 'steps', 'skip', 'gates', 'verify'] as const

export interface Setup { cfg: FactoryConfig; prompts: prompts.PromptSet }

/** Take the repo's pipeline as it is now, at the start of a task and on Retry. */
export async function pinSetup(id: number): Promise<Setup> {
  const path = repos.byId(taskRow(id).repo_id).path
  await assertConfigOk(path)
  const cfg = await repos.config(path)
  const set = prompts.read(path, cfg.steps).set
  db.run('UPDATE tasks SET setup = ? WHERE id = ?', JSON.stringify({ cfg: Object.fromEntries(PINNED.map((k) => [k, cfg[k]])), prompts: set }), id)
  return { cfg, prompts: set }
}

/** The pipeline a task runs on. Limits, importance and git are the repo's current ones. */
export async function setupOf(id: number): Promise<Setup> {
  const t = taskRow(id)
  const path = repos.byId(t.repo_id).path
  const cfg = await repos.config(path)
  if (!t.setup) return { cfg, prompts: prompts.read(path, cfg.steps).set }
  const pinned = JSON.parse(t.setup) as { cfg: Partial<FactoryConfig>; prompts: prompts.PromptSet }
  return { cfg: { ...cfg, ...pinned.cfg }, prompts: pinned.prompts }
}

export const stepOf = (cfg: FactoryConfig, stage: RunStage): PipelineStep | undefined =>
  stage.startsWith('step:') ? cfg.steps.find((s) => s.name === stepName(stage)) : undefined

/** What runs once the code is written, in order. */
export function afterCode(cfg: FactoryConfig): RunStage[] {
  const own = (after: PipelineStep['after']) => cfg.steps.filter((s) => s.after === after).map((s): RunStage => `step:${s.name}`)
  return [...own('implement'), 'verify', ...own('verify')]
}

export function providerFor(cfg: FactoryConfig, stage: RunStage): ProviderName {
  if (stage.startsWith('step:')) return stepOf(cfg, stage)?.agent ?? cfg.agents.default
  return stage === 'spec' ? cfg.agents.spec : stage === 'implement' ? cfg.agents.implement : cfg.agents.review
}

/** The model factory.yaml names for a stage. It belongs to the stage's agent: another one gets its own default. */
export function modelFor(cfg: FactoryConfig, stage: RunStage, agent: ProviderName): string | undefined {
  const own = stage === 'spec' ? cfg.models.spec : stage === 'implement' ? cfg.models.implement : stage === 'verify' ? cfg.models.review : stepOf(cfg, stage)?.model
  return (agent === providerFor(cfg, stage) && own) || defaultModel(cfg, agent)
}

/** Only commands run in this stage, so it needs no plan. */
export const needsNoAgent = (cfg: FactoryConfig, stage: RunStage) => !!stepOf(cfg, stage)?.command || (stage === 'verify' && cfg.skip.includes('ai_review'))

/** What happens after a stage: `wait` = it is the human's turn (or it failed), `fix` = the code goes back to the agent. */
export type Outcome = { then: 'next' } | { then: 'again' } | { then: 'wait' } | { then: 'fix'; what: string; why: string }
