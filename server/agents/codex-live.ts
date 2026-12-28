// Codex for a live talk: one `codex app-server` stays open per discussion, as claude-live.ts does for Claude.
// What it does with messages, stops, questions and subagents: docs/notes/codex-live.md.
import { randomUUID } from 'node:crypto'
import * as usage from './usage.ts'
import { stopped } from './claude.ts'
import { GONE, openThread, readAnswer, startServer, textInput, type Rpc, type TurnEnd } from './codex.ts'
import { killGroup, track } from './procs.ts'
import { liveSetup, type AgentResult, type LiveRequest } from './types.ts'

interface Reply {
  req: LiveRequest
  answer: ReturnType<typeof readAnswer>
  turnId?: string
  /** Messages Codex has not read yet, by the id they are sent with. */
  unread: Map<string, string>
  /** The text it is writing. */
  writing: string
  done: (end: TurnEnd) => void
}
interface Live {
  rpc: Rpc
  threadId: string
  effort?: string
  setup: string
  reply?: Reply
  /** Set while a stopped reply winds down. */
  winding?: Promise<void>
  idle?: ReturnType<typeof setTimeout>
}

const lives = new Map<number, Live>()
/** An open app-server takes memory. After this, the next message starts it again and it resumes its thread. */
const IDLE_MS = 10 * 60_000
const STOP_GRACE_MS = 5000

async function open(id: number, req: LiveRequest): Promise<Live> {
  // Its subagents get the main agent's right to write, and nothing can take that away, so it works alone.
  const rpc = startServer(req.cwd, { detached: true, args: ['-c', 'agents.enabled=false'] })
  track(rpc.proc)
  const live: Live = { rpc, threadId: '', setup: liveSetup(req) }
  rpc.proc.once('close', () => {
    live.reply?.done(GONE)
    close(id, live)
  })
  rpc.onNotification((method, p) => {
    if (live.reply && p.threadId === live.threadId) follow(live, live.reply, method, p)
  })
  const onAbort = () => end(live)
  req.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    live.threadId = await openThread(rpc, req, true)
  } catch (e) {
    end(live)
    throw req.signal?.aborted ? stopped() : e
  } finally {
    req.signal?.removeEventListener('abort', onAbort)
  }
  lives.set(id, live)
  return live
}

function follow(live: Live, reply: Reply, method: string, p: any) {
  const { req, answer, unread } = reply
  if (method === 'turn/started') {
    reply.turnId = p.turn.id
    // What came in while it started.
    for (const [key, text] of unread) pass(live, reply, key, text)
  }
  // The end of a command from an earlier turn.
  if (p.turnId && p.turnId !== reply.turnId) return
  const item = method === 'item/completed' ? p.item : undefined
  if (method === 'item/agentMessage/delta') reply.writing += p.delta ?? ''
  if (item?.type === 'agentMessage') reply.writing = ''
  if (item?.type === 'userMessage' && unread.delete(item.clientId) && reply.writing) {
    // It drops the text it was writing when it reads a message.
    req.onLog?.('text', reply.writing)
    reply.writing = ''
  }
  // With options for each question it is a card, otherwise the plain text says it all.
  if (req.onAsk && item?.questions?.length && item.questions.every((q: any) => q.options?.length)) {
    return req.onAsk(item.questions.map((q: { title: string; options: string[] }) => ({
      question: q.title, header: q.title.replace(/[?:.]+$/, ''), multiSelect: false, options: q.options.map((label) => ({ label, description: '' })),
    })))
  }
  const ended = answer.event(method, p)
  if (!ended) return
  reply.turnId = undefined
  // A message that came in too late for this turn gets one of its own right after.
  if (ended.status === 'completed' && unread.size) say(live, reply, [...unread.values()].join('\n\n'))
  else reply.done(ended)
}

function say(live: Live, reply: Reply, text: string) {
  const { req } = reply
  reply.unread.clear()
  live.rpc.request('turn/start', {
    threadId: live.threadId, input: textInput(text),
    ...(req.modelName ? { model: req.modelName } : {}), ...(req.effort ? { effort: req.effort } : {}),
  }).catch((e: Error) => {
    if (live.reply === reply) reply.done({ status: 'failed', error: { message: e.message } })
  })
}

/** Refused when the turn has just ended: the message is then still unread, and gets the next turn. */
const pass = (live: Live, reply: Reply, key: string, text: string) =>
  live.rpc.request('turn/steer', { threadId: live.threadId, expectedTurnId: reply.turnId, clientUserMessageId: key, input: textInput(text) }).catch(() => {})

function end(live: Live) {
  live.rpc.close()
  killGroup(live.rpc.proc)
}

/** End the app-server. The thread stays on disk, so the talk can go on. */
export function close(id: number, live = lives.get(id)) {
  if (!live) return
  if (lives.get(id) === live) lives.delete(id)
  clearTimeout(live.idle)
  end(live)
}

/** Answer a message, in the app-server that is open for this talk or in a new one. */
export async function run(id: number, req: LiveRequest): Promise<AgentResult> {
  await lives.get(id)?.winding
  if (req.signal?.aborted) throw stopped()
  // A turn can name an effort, but not go back to the default. New instructions need a new start too.
  const before = lives.get(id)
  if (before && ((before.effort && !req.effort) || before.setup !== liveSetup(req))) close(id, before)
  const live = lives.get(id) ?? await open(id, req)
  live.effort = req.effort
  clearTimeout(live.idle)
  const rest = () => (live.idle = setTimeout(() => close(id, live), IDLE_MS).unref())
  /** Commands it left running would go on for as long as it stays open. */
  const clean = () => live.rpc.request('thread/backgroundTerminals/clean', { threadId: live.threadId }).catch(() => {})
  return new Promise<AgentResult>((resolve, reject) => {
    const answer = readAnswer(req, usage.report, live.threadId)
    const onAbort = () => {
      const { turnId } = live.reply!
      live.reply = undefined
      reject(stopped())
      // Without a turn to name there is nothing to interrupt yet.
      if (!turnId) return close(id, live)
      const late = setTimeout(() => close(id, live), STOP_GRACE_MS)
      live.winding = live.rpc.request('turn/interrupt', { threadId: live.threadId, turnId }).then(clean, () => close(id, live)).then(() => {
        clearTimeout(late)
        live.winding = undefined
      })
      rest()
    }
    const done = (ended: TurnEnd) => {
      live.reply = undefined
      req.signal?.removeEventListener('abort', onAbort)
      rest()
      void clean()
      answer.finish(live.rpc, ended).then(resolve, (e) => {
        close(id, live)
        reject(e)
      })
    }
    live.reply = { req, answer, unread: new Map(), writing: '', done }
    req.signal?.addEventListener('abort', onAbort, { once: true })
    say(live, live.reply, req.prompt)
  })
}

/** Give Codex a message while it works. False when no reply is running. */
export function steer(id: number, text: string): boolean {
  const live = lives.get(id)
  if (!live?.reply) return false
  const key = randomUUID()
  live.reply.unread.set(key, text)
  if (live.reply.turnId) pass(live, live.reply, key, text)
  return true
}
