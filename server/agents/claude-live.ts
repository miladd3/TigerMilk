// Claude for a live talk: one `claude` stays open per discussion, driven through the Agent SDK, so a message
// can reach it mid-reply, and a stop or another model needs no restart. It is still the installed CLI with
// its own login. What it does with messages, stops and questions: docs/notes/claude-live.md.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { query, type EffortLevel, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import * as usage from './usage.ts'
import { env } from '../shared/env.ts'
import { safeEnv } from '../shared/childenv.ts'
import { TOOLS, readAnswer, spent, stopped } from './claude.ts'
import { modelOf } from './model.ts'
import { killGroup, track } from './procs.ts'
import type { AgentRequest, AgentResult } from './types.ts'
import type { Question } from '../../shared/types.ts'

export interface LiveRequest extends AgentRequest {
  /** Claude asks the human to choose. It then ends its reply; the choice comes as the next message. */
  onAsk?: (questions: Question[]) => void
}

interface Reply {
  req: LiveRequest
  answer: ReturnType<typeof readAnswer>
  /** Messages Claude has not read yet. */
  unread: Set<string>
  done: (code: number | null) => void
}
interface Live {
  q: Query
  proc?: ChildProcess
  err: string
  /** Tokens of the session so far, once the CLI has said so. */
  spent?: number
  push: (text: string) => string
  model: string
  effort?: string
  reply?: Reply
  /** Set while a stopped reply winds down. */
  winding?: Promise<void>
  wound?: () => void
  idle?: ReturnType<typeof setTimeout>
}

const lives = new Map<number, Live>()
/** An open CLI takes memory. After this, the next message starts it again and it resumes its session. */
const IDLE_MS = 10 * 60_000
const STOP_GRACE_MS = 5000

const ASKED = 'The question is on their screen. End your reply now, without repeating it. Their answer is the next message.'
const REFUSED = 'Factory does not allow this here. Find another way, or tell them what you needed.'

/** More wait for their turn. */
const MAX_HELPERS = 4
// They have no tool that writes or runs anything, so they can't get in the way of the main agent or each other.
const HELPER = {
  description: 'Looks into one thing in the code or on the web and reports back. It only reads. Use helpers when the owner asks for them, or when a big question splits into separate parts: start them all in one message, so they work at the same time. Each knows only what you write to it.',
  prompt: 'You help another agent with one question about this repository. Look into it and report what you found: brief and concrete, with file paths and line numbers. Say what you could not find. You can only read.',
  tools: [...TOOLS.read, 'WebSearch', 'WebFetch'],
}

function inbox() {
  const waiting: SDKUserMessage[] = []
  let wake = () => {}
  async function* messages() {
    for (;;) {
      while (waiting.length) yield waiting.shift()!
      await new Promise<void>((r) => (wake = r))
    }
  }
  return {
    messages: messages(),
    push(text: string) {
      const uuid = randomUUID()
      // next: Claude reads it between two steps of a running reply.
      waiting.push({ type: 'user', uuid, priority: 'next', parent_tool_use_id: null, message: { role: 'user', content: text } })
      wake()
      return uuid
    },
  }
}

function open(id: number, req: LiveRequest): Live {
  const { messages, push } = inbox()
  const tools = req.onHelper ? [...TOOLS[req.tools], 'Agent'] : TOOLS[req.tools]
  const model = modelOf('claude', req)
  // query() starts the CLI right away, which fills in `proc`.
  const live = { push, model, effort: req.effort, err: '', spent: req.resume ? undefined : 0 } as Live
  live.q = query({
    prompt: messages,
    options: {
      cwd: req.cwd,
      pathToClaudeCodeExecutable: env.claudeBin,
      // No Factory secrets, and nothing that goes on by itself after the reply.
      env: {
        ...safeEnv(), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
        // No built-in helpers: they can write. The limit counts all tools that run side by side.
        CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1', CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY: String(MAX_HELPERS),
      },
      agents: req.onHelper ? { helper: HELPER } : undefined,
      // `fork`, a copy of the main agent with all its tools, is there even without the built-in helpers.
      hooks: { PreToolUse: [{ matcher: 'Agent', hooks: [async (i) => {
        if (i.hook_event_name !== 'PreToolUse' || (i.tool_input as { subagent_type?: string }).subagent_type === 'helper') return {}
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Only the type "helper" is available here.' } }
      }] }] },
      // The same limits as a run (claudeArgs).
      settingSources: [],
      strictMcpConfig: true,
      tools: req.onAsk ? [...tools, 'AskUserQuestion'] : tools,
      permissionMode: req.tools === 'discuss' ? 'acceptEdits' : 'default',
      systemPrompt: { type: 'preset', preset: 'claude_code', append: req.system },
      includePartialMessages: true,
      model,
      effort: req.effort as EffortLevel | undefined,
      resume: req.resume,
      // As flags: the SDK's own allowedTools warns on every start that canUseTool isn't asked about these tools.
      extraArgs: { allowedTools: tools.join(','), 'replay-user-messages': null },
      canUseTool: async (name, input) => {
        if (name !== 'AskUserQuestion') return { behavior: 'deny', message: REFUSED }
        live.reply?.req.onAsk?.(input.questions as Question[])
        return { behavior: 'deny', message: ASKED }
      },
      spawnClaudeCodeProcess: (o) => {
        const p = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
        track(p)
        p.stderr.on('data', (c) => (live.err = (live.err + c).slice(-4000)))
        live.proc = p
        return p
      },
    },
  })
  lives.set(id, live)

  void (async () => {
    try {
      for await (const m of live.q) {
        // Claude repeats a message when it reads it.
        if (m.type === 'user' && m.uuid) live.reply?.unread.delete(m.uuid)
        live.reply?.answer.event(m)
        if (m.type !== 'result') continue
        live.spent = spent(m)
        if (!live.reply) live.wound?.()
        // A message that came in too late for this reply gets one of its own right after.
        else if (!live.reply.unread.size) live.reply.done(0)
      }
    } catch (e) {
      live.err ||= (e as Error).message
    }
    live.reply?.done(live.proc?.exitCode ?? null)
    close(id, live)
  })()
  return live
}

/** End the CLI. The session stays on disk, so the talk can go on. */
export function close(id: number, live = lives.get(id)) {
  if (!live) return
  if (lives.get(id) === live) lives.delete(id)
  clearTimeout(live.idle)
  live.wound?.()
  live.q.close()
  if (live.proc) killGroup(live.proc)
}

/** Answer a message, in the CLI that is open for this talk or in a new one. */
export async function run(id: number, req: LiveRequest): Promise<AgentResult> {
  await lives.get(id)?.winding
  if (req.signal?.aborted) throw stopped()
  const live = lives.get(id) ?? open(id, req)
  clearTimeout(live.idle)
  const reply = new Promise<AgentResult>((resolve, reject) => {
    const answer = readAnswer(req, usage.report, live.spent)
    const done = (code: number | null) => {
      live.reply = undefined
      req.signal?.removeEventListener('abort', onAbort)
      live.idle = setTimeout(() => close(id, live), IDLE_MS).unref()
      try {
        resolve(answer.finish(code, live.err))
      } catch (e) {
        close(id, live)
        reject(e)
      }
    }
    const onAbort = () => {
      const { unread } = live.reply!
      live.reply = undefined
      reject(stopped())
      // A message still waiting would start a new reply after the stop.
      if (unread.size) return close(id, live)
      const late = setTimeout(() => close(id, live), STOP_GRACE_MS)
      live.winding = new Promise<void>((r) => (live.wound = r)).then(() => {
        clearTimeout(late)
        live.winding = live.wound = undefined
      })
      live.idle = setTimeout(() => close(id, live), IDLE_MS).unref()
      live.q.interrupt().catch(() => close(id, live))
    }
    live.reply = { req, answer, unread: new Set(), done }
    req.signal?.addEventListener('abort', onAbort, { once: true })
  })
  setModel(id, modelOf('claude', req), req.effort)
  live.reply!.unread.add(live.push(req.prompt))
  return reply
}

/** Give Claude a message while it works. False when no reply is running. */
export function steer(id: number, text: string): boolean {
  const live = lives.get(id)
  if (!live?.reply) return false
  live.reply.unread.add(live.push(text))
  return true
}

/** Takes effect at Claude's next step, also in the middle of a reply. */
export function setModel(id: number, model: string, effort?: string) {
  const live = lives.get(id)
  if (!live) return
  const failed = () => close(id, live)
  if (model !== live.model) live.q.setModel(model).catch(failed)
  if (effort !== live.effort) live.q.applyFlagSettings({ effortLevel: (effort as EffortLevel | undefined) ?? null }).catch(failed)
  Object.assign(live, { model, effort })
}
