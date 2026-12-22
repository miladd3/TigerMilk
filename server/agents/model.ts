// Which model a call runs on: the one factory.yaml names, else the server's settings.
import { env } from '../shared/env.ts'
import type { FactoryConfig, ProviderName } from '../../shared/types.ts'
import type { AgentRequest } from './types.ts'

export function modelOf(agent: ProviderName, req: Pick<AgentRequest, 'model' | 'modelName'>): string {
  if (req.modelName) return req.modelName
  if (agent === 'codex') return env.models.codex ?? 'codex default'
  return req.model === 'fast' ? env.models.fast : env.models.smart
}

/** The model factory.yaml sets for the default agent: a model name means nothing to the other agent. */
export function defaultModel(cfg: FactoryConfig, agent: ProviderName): string | undefined {
  return agent === cfg.agents.default ? cfg.models.default : undefined
}
