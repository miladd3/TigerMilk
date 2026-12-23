// The official `codex app-server` (JSON-RPC over stdio, SPEC §8.1). Protocol: docs/notes/codex-app-server-protocol.md.
// One app-server process per call; discussions keep one open (codex-live.ts). No tokens are read or stored: codex uses its own login.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { env } from '../shared/env.ts'
import { safeEnv } from '../shared/childenv.ts'
import { strictSchema } from './schema.ts'
import { isLimitMessage, parseResetTime } from './limits.ts'
import { LimitError, type AgentRequest, type AgentResult, type Provider, type UsageReporter } from './types.ts'

const LIMIT_CODES = new Set(['usageLimitExceeded'])

export interface Rpc {
  request<T = any>(method: string, params?: unknown): Promise<T>
  notify(method: string, params?: unknown): void
  onNotification(fn: (method: string, params: any) => void): void
  close(): void
  proc: ChildProcessWithoutNullStreams
}

export function startServer(cwd: string, o: { signal?: AbortSignal; detached?: boolean; args?: string[] } = {}): Rpc {
  const proc = spawn(env.codexBin, ['app-server', ...(o.args ?? [])], { cwd, env: safeEnv({ OPENAI_API_KEY: process.env.OPENAI_API_KEY }), signal: o.signal, detached: o.detached })
  proc.stdin.on('error', () => {}) // a codex that exits early must not crash the server (EPIPE)
  let nextId = 1
  let buf = ''
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  const listeners: ((m: string, p: any) => void)[] = []
  let stderr = ''

  const write = (msg: unknown) => proc.stdin.write(JSON.stringify(msg) + '\n')
  proc.stderr.on('data', (c) => (stderr = (stderr + c).slice(-4000)))
  proc.stdout.on('data', (chunk) => {
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg.id !== undefined && msg.method) {
        // Server → client request. We run unattended: decline anything that asks for approval.
        const m: string = msg.method
        if (m === 'item/permissions/requestApproval') write({ id: msg.id, error: { code: -32601, message: 'declined: TigerMilk runs unattended' } })
        else if (m.endsWith('requestApproval')) write({ id: msg.id, result: { decision: 'decline' } })
        else if (m === 'execCommandApproval' || m === 'applyPatchApproval') write({ id: msg.id, result: { decision: 'abort' } })
        else if (m === 'mcpServer/elicitation/request') write({ id: msg.id, result: { action: 'decline', content: null, _meta: null } })
        else write({ id: msg.id, error: { code: -32601, message: 'unsupported' } })
      } else if (msg.id !== undefined) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p?.reject(new Error(msg.error.message ?? 'codex error'))
        else p?.resolve(msg.result)
      } else if (msg.method) for (const l of listeners) l(msg.method, msg.params ?? {})
    }
  })
  const fail = (e: Error) => {
    for (const p of pending.values()) p.reject(e)
    pending.clear()
  }
  proc.on('error', (e) => fail(e.name === 'AbortError' ? e : new Error(`could not start codex: ${e.message}`)))
  proc.on('close', (code) => fail(new Error(`codex app-server exited ${code}: ${stderr.slice(-500)}`)))

  return {
    proc,
    request(method, params) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        write({ id, method, params })
      })
    },
    notify(method, params) {
      write(params === undefined ? { method } : { method, params })
    },
    onNotification(fn) {
      listeners.push(fn)
    },
    close() {
      proc.stdin.end()
      proc.kill()
    },
  }
}

async function handshake(rpc: Rpc, experimentalApi = false) {
  await rpc.request('initialize', { clientInfo: { name: 'tigermilk', title: 'TigerMilk', version: '0.1.0' }, capabilities: experimentalApi ? { experimentalApi } : null })
  rpc.notify('initialized')
}

/**
 * RateLimitSnapshot → our usage sample (resetsAt is unix seconds). The fullest window decides, and its reset
 * time goes with it: a full 5-hour window resumes at the 5-hour reset, not at the weekly one.
 */
export function fromSnapshot(s: any) {
  const windows = ([s?.primary, s?.secondary].filter(Boolean) as { usedPercent?: number; resetsAt?: number | null }[])
    .filter((w) => typeof w.usedPercent === 'number')
    .sort((a, b) => b.usedPercent! - a.usedPercent!)
  const top = windows[0]
  return {
    utilization: top?.usedPercent,
    resetsAt: typeof top?.resetsAt === 'number' ? top.resetsAt * 1000 : undefined,
    limited: !!s?.rateLimitReachedType,
  }
}

export const textInput = (text: string) => [{ type: 'text', text, text_elements: [] }]

/** Say hello, then start the thread or go on with the one the request names. Returns its id. */
export async function openThread(rpc: Rpc, req: AgentRequest, experimentalApi = false): Promise<string> {
  await handshake(rpc, experimentalApi)
  const params = {
    cwd: req.cwd,
    model: req.modelName ?? env.models.codex ?? null,
    approvalPolicy: 'never',
    sandbox: req.tools === 'edit' || req.tools === 'discuss' ? 'workspace-write' : 'read-only',
    developerInstructions: req.system ?? null,
  }
  let threadId = req.resume
  if (threadId) await rpc.request('thread/resume', { threadId, ...params })
  else threadId = (await rpc.request<{ thread: { id: string } }>('thread/start', { ...params, ephemeral: !req.persist })).thread.id
  req.onSession?.(threadId)
  return threadId
}

export interface TurnEnd {
  status: string
  error?: any
}
export const GONE: TurnEnd = { status: 'failed', error: { message: 'codex app-server stopped' } }

/** Follows the events of one answer. `event` returns how the turn ended, once it has. */
export function readAnswer<T>(req: AgentRequest, report: UsageReporter, threadId: string) {
  let lastSnapshot: any
  let tokens = 0
  let context: number | undefined
  let finalText = ''
  return {
    event(method: string, p: any): TurnEnd | undefined {
      if (p.threadId && p.threadId !== threadId) return
      if (method === 'item/completed') {
        const it = p.item ?? {}
        if (it.type === 'agentMessage' && typeof it.text === 'string') {
          if (it.phase !== 'commentary') finalText = it.text
          if (!req.schema || !/^\s*[{[]/.test(it.text)) req.onLog?.('text', it.text)
        } else if (it.type === 'commandExecution') req.onLog?.('tool', `Bash ${String(it.command ?? '').slice(0, 200)}`)
        else if (it.type === 'fileChange') req.onLog?.('tool', `Edit ${(it.changes ?? []).map((c: any) => c.path).join(', ')}`)
      } else if (method === 'item/agentMessage/delta') {
        if (typeof p.delta === 'string') req.onDelta?.(p.delta)
      } else if (method === 'thread/tokenUsage/updated') {
        // `last` is this turn; `total` would count a resumed thread's earlier turns again.
        const u = p.tokenUsage
        tokens += u?.last?.totalTokens ?? 0
        if (u?.last && u.modelContextWindow) context = (u.last.totalTokens / u.modelContextWindow) * 100
      } else if (method === 'account/rateLimits/updated') {
        lastSnapshot = { ...lastSnapshot, ...p.rateLimits }
        report('codex', fromSnapshot(lastSnapshot))
      } else if (method === 'turn/completed') return { status: p.turn?.status, error: p.turn?.error }
    },

    async finish(rpc: Rpc, end: TurnEnd): Promise<AgentResult<T>> {
      report('codex', {}, tokens)
      if (end.status !== 'completed') {
        const info = end.error?.codexErrorInfo
        const message = String(end.error?.message ?? `turn ${end.status}`)
        if ((typeof info === 'string' && LIMIT_CODES.has(info)) || isLimitMessage(message)) {
          let resetAt = parseResetTime(message)
          try {
            const rl = await rpc.request<{ rateLimits: any }>('account/rateLimits/read')
            const s = fromSnapshot(rl.rateLimits)
            report('codex', { ...s, limited: true })
            resetAt = s.resetsAt ?? resetAt
          } catch { /* keep the parsed time */ }
          throw new LimitError(`Plan limit reached: ${message.slice(0, 300)}`, resetAt, threadId)
        }
        throw new Error(`codex error: ${message.slice(0, 500)}`)
      }
      let data: unknown
      if (req.schema) {
        try {
          data = JSON.parse(finalText.replace(/^```(?:json)?\s*|\s*```$/g, ''))
        } catch {
          throw new Error('codex did not return structured output')
        }
      }
      return { text: finalText, data: data as T, sessionId: threadId, tokens, costUsd: 0, context }
    },
  }
}

export function createCodex(report: UsageReporter): Provider {
  let availableCache: { at: number; ok: boolean } | undefined

  return {
    name: 'codex',

    async available() {
      if (availableCache && Date.now() - availableCache.at < 60_000) return availableCache.ok
      let ok = false
      try {
        const rpc = startServer(process.cwd())
        const timer = setTimeout(() => rpc.close(), 10_000)
        try {
          await handshake(rpc)
          const acc = await rpc.request<{ account: unknown }>('account/read', {})
          ok = !!acc?.account
        } finally {
          clearTimeout(timer)
          rpc.close()
        }
      } catch {
        ok = false
      }
      availableCache = { at: Date.now(), ok }
      return ok
    },

    async models() {
      const rpc = startServer(process.cwd())
      const timer = setTimeout(() => rpc.close(), 15_000)
      try {
        await handshake(rpc)
        const { data } = await rpc.request<{ data: Record<string, any>[] }>('model/list', {})
        return data.map((m) => ({ value: m.model, name: m.displayName, efforts: m.supportedReasoningEfforts.map((e: any) => e.reasoningEffort), isDefault: m.isDefault }))
      } finally {
        clearTimeout(timer)
        rpc.close()
      }
    },

    async run<T>(req: AgentRequest): Promise<AgentResult<T>> {
      const rpc = startServer(req.cwd, { signal: req.signal })
      try {
        const threadId = await openThread(rpc, req)
        const answer = readAnswer<T>(req, report, threadId)
        const done = new Promise<TurnEnd>((resolve) => {
          rpc.onNotification((method, p) => {
            const end = answer.event(method, p)
            if (end) resolve(end)
          })
          rpc.proc.on('close', () => resolve(GONE))
        })
        await rpc.request('turn/start', {
          threadId,
          input: textInput(req.prompt),
          ...(req.effort ? { effort: req.effort } : {}),
          ...(req.schema ? { outputSchema: strictSchema(req.schema) } : {}),
        })
        return await answer.finish(rpc, await done)
      } finally {
        rpc.close()
      }
    },
  }
}
