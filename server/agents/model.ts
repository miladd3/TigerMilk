// Which model a call runs on: the one tigermilk.yaml names, else the server's settings.
import { env } from '../shared/env.ts'
import type { AgentRole, TigermilkConfig, ProviderName } from '../../shared/types.ts'
import type { AgentRequest } from './types.ts'

export function modelOf(agent: ProviderName, req: Pick<AgentRequest, 'model' | 'modelName'>): string {
  if (req.modelName) return req.modelName
  if (agent === 'codex') return env.models.codex ?? 'codex default'
  return req.model === 'fast' ? env.models.fast : env.models.smart
}

/** The model and effort tigermilk.yaml sets for a role, else for the default agent. They mean nothing to the other agent. */
export function choice(cfg: TigermilkConfig, role: Exclude<AgentRole, 'explain'>, agent: ProviderName): { modelName?: string; effort?: string } {
  const from = [role, 'default' as const].filter((r) => cfg.agents[r] === agent)
  return { modelName: from.map((r) => cfg.models[r]).find(Boolean), effort: from.map((r) => cfg.efforts[r]).find(Boolean) }
}
