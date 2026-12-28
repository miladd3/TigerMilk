// What the rest of the server knows about agents. Providers wrap the official CLIs (SPEC §8.1).
import type { AgentModel, Subagent, ProviderName, Question } from '../../shared/types.ts'

/** discuss = edit, plus the web. */
export type ToolMode = 'none' | 'read' | 'edit' | 'discuss'

const READ = ['Read', 'Grep', 'Glob']
const WEB = ['WebSearch', 'WebFetch']
/** These can't change anything. */
export const SAFE_TOOLS = [...READ, ...WEB]
export const ALL_TOOLS = [...READ, 'Edit', 'Write', 'Bash', ...WEB]
/** What Claude may use when tigermilk.yaml doesn't say. Subagents get no tool that writes or runs anything, so they can't get in each other's way. */
export const TOOLS = { none: [] as string[], read: READ, edit: [...READ, 'Edit', 'Write', 'Bash'], discuss: ALL_TOOLS, subagent: SAFE_TOOLS }

export interface AgentRequest {
  prompt: string
  cwd: string
  /** fast = the explanations on the review page; smart = everything else. */
  model?: 'fast' | 'smart'
  /** The model tigermilk.yaml names; wins over `model`. */
  modelName?: string
  /** How hard it thinks. */
  effort?: string
  tools: ToolMode
  /** The tools of that mode by name, from tigermilk.yaml. Only Claude has them: Codex has a sandbox. */
  toolNames?: string[]
  /** JSON schema the final answer must follow. */
  schema?: object
  /** Continue this provider session (claude session id / codex thread id). */
  resume?: string
  system?: string
  /** Keep the session on disk so a later call can resume it. */
  persist?: boolean
  signal?: AbortSignal
  onLog?: (kind: 'text' | 'tool' | 'status', text: string) => void
  /** Pieces of a text as it is written; the whole text still arrives through onLog. */
  onDelta?: (text: string) => void
  /** News of an agent that this one started, by its id; `step` is one more thing it did. */
  onSubagent?: (id: string, news: Partial<Omit<Subagent, 'steps'>> & { step?: string }) => void
  /** Called as soon as the session id is known, so a crash mid-run can still resume it. */
  onSession?: (id: string) => void
}

/** A message in a talk, where the agent stays open. */
export interface LiveRequest extends AgentRequest {
  /** The agent asks the human to choose. The choice comes as the next message. */
  onAsk?: (questions: Question[]) => void
  /** The subagents Claude may start: when, what they are told, what they may use, and how many at once. */
  subagents?: { description: string; prompt: string; tools: string[]; max: number }
}

/** What an open agent got at its start and can't be given later. */
export const liveSetup = (r: LiveRequest) => JSON.stringify([r.system, r.toolNames, r.subagents])

export interface AgentResult<T = unknown> {
  text: string
  data: T
  sessionId: string
  tokens: number
  /** What the CLI reports: since claude 2.1.277 the whole session so far, not just this call. An estimate, also on a plan. */
  costUsd: number
  /** 0..100: how full the model's context window is, when the CLI reports it. */
  context?: number
}

/** The plan's usage limit was hit. Not an error: the run waits and resumes (SPEC §8.2). */
export class LimitError extends Error {
  resetAt?: number
  sessionId?: string
  constructor(message: string, resetAt?: number, sessionId?: string) {
    super(message)
    this.resetAt = resetAt
    this.sessionId = sessionId
  }
}

/** The CLI no longer knows the session (deleted, other machine): start a new one. */
export const isSessionGone = (e: Error) => /no rollout found|no conversation found|session.*not found|could not find session/i.test(e.message)

export interface UsageSample {
  /** 0..100 */
  utilization?: number
  resetsAt?: number
  limited?: boolean
}

export interface Provider {
  name: ProviderName
  /** Binary present and logged in. Cached briefly; `fresh` asks again. */
  available(fresh?: boolean): Promise<boolean>
  /** What the CLI offers, asked from the CLI itself; `isDefault` is its own choice. No prompt is sent. */
  models(): Promise<(AgentModel & { isDefault: boolean })[]>
  run<T = unknown>(req: AgentRequest): Promise<AgentResult<T>>
}

export type UsageReporter = (provider: ProviderName, sample: UsageSample, tokens?: number) => void
