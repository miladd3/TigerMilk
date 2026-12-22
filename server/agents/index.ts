// Provider registry and the helper for interactive calls (Ask, flow, explanations).
import { createClaude } from './claude.ts'
import { createCodex } from './codex.ts'
import * as usage from '../usage.ts'
import { schedule } from '../queue.ts'
import type { AgentRequest, AgentResult, Provider } from './types.ts'
import type { ProviderName } from '../../shared/types.ts'

export const providers: Record<ProviderName, Provider> = {
  claude: createClaude(usage.report),
  codex: createCodex(usage.report),
}

/** Run a short call the user is waiting for. Goes ahead of background runs. */
export function interactive<T>(provider: ProviderName, req: AgentRequest): Promise<AgentResult<T>> {
  return schedule({ priority: 'interactive', provider, start: () => providers[provider].run<T>(req) })
}
