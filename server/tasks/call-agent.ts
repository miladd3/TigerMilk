// Ask a run's agent for something. Every stage that uses an agent goes through here.
import * as db from '../shared/db.ts'
import * as usage from '../agents/usage.ts'
import { providers } from '../agents/index.ts'
import { modelOf } from '../agents/model.ts'
import type { AgentRequest, AgentResult } from '../agents/types.ts'
import { choiceFor } from './stages.ts'
import { type RunRow, log } from './store.ts'
import type { TigermilkConfig } from '../../shared/types.ts'

/** Send one request to the run's agent, and keep exactly what was sent. */
export async function callAgent<T>(r: RunRow, cfg: TigermilkConfig, signal: AbortSignal, req: AgentRequest): Promise<AgentResult<T>> {
  const { modelName, effort } = choiceFor(cfg, r.stage, r.agent)
  db.run('INSERT INTO run_prompts (run_id, at, agent, model, system, prompt, answer, resumed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    r.id, db.now(), r.agent, modelOf(r.agent, { ...req, modelName }), req.system ?? '', req.prompt, JSON.stringify(req.schema, null, 2) ?? '', r.session_id ? 1 : 0)
  const result = await providers[r.agent].run<T>({
    ...req, modelName, effort, toolNames: req.tools === 'none' ? undefined : cfg.tools[req.tools], signal, persist: true, resume: r.session_id ?? undefined,
    onSession: (id) => db.run('UPDATE runs SET session_id = ? WHERE id = ?', id, r.id),
    onLog: (kind, text) => log(r.id, kind, text),
  })
  usage.succeeded(r.agent)
  return result
}
