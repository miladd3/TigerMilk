// Provider registry and the helper for interactive calls (Ask, explanations).
import { createClaude, modelLabel } from './claude.ts'
import { createCodex } from './codex.ts'
import * as usage from './usage.ts'
import { env } from '../shared/env.ts'
import { choice } from './model.ts'
import { schedule } from './queue.ts'
import type { AgentRequest, AgentResult, Provider } from './types.ts'
import type { AgentModels, TigermilkConfig, ProviderName } from '../../shared/types.ts'

export const providers: Record<ProviderName, Provider> = {
  claude: createClaude(usage.report),
  codex: createCodex(usage.report),
}

/** Run a short call the user is waiting for. Goes ahead of background runs. */
export function interactive<T>(provider: ProviderName, req: AgentRequest): Promise<AgentResult<T>> {
  return schedule({ priority: 'interactive', provider, start: () => providers[provider].run<T>(req) })
}

/** Asking takes a moment, and the list only changes when the CLI is updated. */
const lists = new Map<ProviderName, { at: number; models: ReturnType<Provider['models']> }>()
function listModels(p: ProviderName) {
  let l = lists.get(p)
  if (!l || Date.now() - l.at > 3_600_000) {
    l = { at: Date.now(), models: providers[p].models() }
    lists.set(p, l)
    l.models.catch(() => lists.delete(p))
  }
  return l.models
}

/** The models of every agent that is signed in, for a discussion; the one tigermilk.yaml names comes first. */
export async function models(cfg: TigermilkConfig): Promise<AgentModels[]> {
  const agents = await Promise.all((Object.keys(providers) as ProviderName[]).map(async (agent) => {
    if (!(await providers[agent].available())) return []
    const listed = await listModels(agent).catch((e: Error) => (console.warn(`[agents] ${agent}: ${e.message}`), []))
    const list = listed.map(({ isDefault, ...m }) => m)
    const set = choice(cfg, 'discussion', agent)
    const value = set.modelName ?? (agent === 'claude' ? env.models.smart : env.models.codex) ?? listed.find((m) => m.isDefault)?.value ?? ''
    // tigermilk.yaml can name a model that the list doesn't have, like an older version.
    if (!list.some((m) => m.value === value)) list.unshift({ value, name: modelLabel(value) || 'default model', efforts: [] })
    return [{ agent, default: value, effort: set.effort, models: list }]
  }))
  return agents.flat().sort((a, b) => Number(b.agent === cfg.agents.discussion) - Number(a.agent === cfg.agents.discussion))
}
