// The official `claude` CLI in print mode with stream-json output (SPEC §8.1).
// No tokens are read or stored here: the CLI uses its own login, or an API key passed through env.
import { spawn } from 'node:child_process'
import { env } from '../shared/env.ts'
import { safeEnv } from '../shared/childenv.ts'
import { killGroup, track } from './procs.ts'
import { modelOf } from './model.ts'
import { strictSchema } from './schema.ts'
import { isLimitMessage, parseResetTime } from './limits.ts'
import { LimitError, type AgentRequest, type AgentResult, type Provider, type UsageReporter } from './types.ts'

export const TOOLS = {
  none: [] as string[],
  read: ['Read', 'Grep', 'Glob'],
  edit: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
  discuss: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch'],
}

export function claudeArgs(req: AgentRequest): string[] {
  const tools = TOOLS[req.tools]
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', modelOf('claude', req),
    // Ignore the user's own settings, hooks and MCP servers: runs must be reproducible.
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', tools.join(','),
  ]
  if (req.effort) args.push('--effort', req.effort)
  if (tools.length) args.push('--allowedTools', ...tools)
  if (req.tools === 'edit' || req.tools === 'discuss') args.push('--permission-mode', 'acceptEdits')
  if (req.onDelta) args.push('--include-partial-messages')
  if (req.schema) args.push('--json-schema', JSON.stringify(strictSchema(req.schema)))
  if (req.resume) args.push('--resume', req.resume)
  if (req.system) args.push('--append-system-prompt', req.system)
  if (!req.persist && !req.resume) args.push('--no-session-persistence')
  return args
}

/** claude-opus-5-5 → Opus 5.5. Any other name stays as it is. */
export function modelLabel(id: string): string {
  const m = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/)
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id
}

/** After its final answer the CLI normally exits at once; if it doesn't (it waits for a command still running), stop it. */
const EXIT_GRACE_MS = 5000

/** What a stopped answer ends with. */
export function stopped(): Error {
  const e = new Error('stopped')
  e.name = 'AbortError'
  return e
}

/** These have a place of their own in the chat. */
const SHOWN = ['AskUserQuestion', 'Agent']

function describeTool(name: string, input: Record<string, any>): string {
  const target = input.file_path ?? input.path ?? input.pattern ?? input.command ?? input.query ?? input.url ?? ''
  return `${name} ${String(target).slice(0, 200)}`.trim()
}

/** Tokens of the whole session so far, helpers included. */
export const spent = (result: Record<string, any>): number =>
  Object.values<any>(result.modelUsage ?? {}).reduce((n, u) => n + (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0), 0)

/**
 * Follows the events of one answer, from the CLI's output or from the Agent SDK. `before`: what the session
 * had spent; without it only the main agent's tokens are known.
 */
export function readAnswer<T>(req: AgentRequest, report: UsageReporter, before?: number) {
  let sessionId = req.resume ?? ''
  let result: Record<string, any> | undefined
  let rejectedUntil: number | undefined
  let lastText = ''
  let tokens = 0
  /** The main agent's last request: its input is what fills the context window. */
  let last: Record<string, any> | undefined

  return {
    event(ev: Record<string, any>) {
      if (ev.session_id && ev.session_id !== sessionId) {
        sessionId = ev.session_id
        req.onSession?.(sessionId)
      }
      if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
        const info = ev.rate_limit_info
        // The fullest window decides: its usage and its reset time go together.
        const windows = (Object.values(info.unifiedWindows ?? {}) as { utilization?: number; resetsAt?: number }[])
          .filter((w) => typeof w.utilization === 'number')
          .sort((a, b) => b.utilization! - a.utilization!)
        const top = windows[0]
        const resetsAt = (top?.resetsAt ?? info.resetsAt) ? (top?.resetsAt ?? info.resetsAt) * 1000 : undefined
        const limited = info.status === 'rejected'
        if (limited) rejectedUntil = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : resetsAt
        report('claude', { utilization: top ? top.utilization! * 100 : undefined, resetsAt, limited })
      } else if (ev.type === 'stream_event') {
        const d = ev.event?.delta
        if (!ev.parent_tool_use_id && d?.type === 'text_delta' && d.text) req.onDelta?.(d.text)
      } else if (ev.type === 'system' && ev.subtype === 'task_started' && ev.task_type === 'local_agent') {
        req.onHelper?.(ev.tool_use_id, { title: ev.description, state: 'running' })
      } else if (ev.type === 'system' && ev.subtype === 'task_notification') {
        req.onHelper?.(ev.tool_use_id, { state: ev.status, report: ev.status === 'stopped' ? undefined : ev.summary })
      } else if (ev.type === 'assistant' && ev.parent_tool_use_id) {
        for (const c of ev.message?.content ?? []) if (c.type === 'tool_use') req.onHelper?.(ev.parent_tool_use_id, { step: describeTool(c.name, c.input ?? {}) })
      } else if (ev.type === 'assistant') {
        if (ev.message?.usage) last = ev.message
        for (const c of ev.message?.content ?? []) {
          if (c.type === 'text' && c.text) {
            lastText = c.text
            if (!req.schema || !/^\s*[{[]/.test(c.text)) req.onLog?.('text', c.text)
          } else if (c.type === 'tool_use' && !SHOWN.includes(c.name)) req.onLog?.('tool', describeTool(c.name, c.input ?? {}))
        }
      } else if (ev.type === 'result') {
        result = ev
        const u = ev.usage ?? {}
        if (before !== undefined) tokens = spent(ev) - before
        else tokens += (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      }
    },

    /** The answer, once the CLI is done. Throws when there is none; `err` is what the CLI said about it. */
    finish(code: number | null, err: string): AgentResult<T> {
      const text: string = result?.result ?? result?.errors?.join('\n') ?? lastText
      const message = String(text || err || `claude exited ${code}`)
      // A finished, successful result is kept even if a rate-limit event said "rejected" along the way.
      const failed = !result || result.is_error
      if (failed && (rejectedUntil !== undefined || isLimitMessage(message))) {
        throw new LimitError(`Plan limit reached: ${message.slice(0, 300)}`, rejectedUntil ?? parseResetTime(message), sessionId || undefined)
      }
      if (!result) throw new Error(`claude exited ${code}: ${(err || lastText).slice(0, 500)}`)
      if (result.is_error) throw new Error(`claude error: ${message.slice(0, 500)}`)
      const costUsd = Number(result.total_cost_usd ?? 0)
      report('claude', {}, tokens)
      let data = result.structured_output
      if (req.schema && data === undefined) {
        try {
          data = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
        } catch {
          throw new Error('claude did not return structured output')
        }
      }
      const window = Object.entries<any>(result.modelUsage ?? {}).find(([name]) => last?.model && name.startsWith(last.model))?.[1].contextWindow
      const filled = (last?.usage.input_tokens ?? 0) + (last?.usage.cache_read_input_tokens ?? 0) + (last?.usage.cache_creation_input_tokens ?? 0)
      return { text, data: data as T, sessionId, tokens, costUsd, context: window ? (filled / window) * 100 : undefined }
    },
  }
}

export function createClaude(report: UsageReporter): Provider {
  let availableCache: { at: number; ok: boolean } | undefined

  return {
    name: 'claude',

    async available(fresh) {
      if (!fresh && availableCache && Date.now() - availableCache.at < 60_000) return availableCache.ok
      // `claude auth status` prints {"loggedIn": …} without any token.
      const ok = await new Promise<boolean>((resolve) => {
        const p = spawn(env.claudeBin, ['auth', 'status'], { stdio: ['ignore', 'pipe', 'ignore'] })
        let out = ''
        p.stdout.on('data', (c) => (out += c))
        p.on('error', () => resolve(false))
        p.on('close', () => {
          try {
            resolve(JSON.parse(out).loggedIn === true)
          } catch {
            resolve(false)
          }
        })
      })
      availableCache = { at: Date.now(), ok }
      return ok
    },

    // The control request the Agent SDK opens every session with (docs/notes/claude-stream-json.md).
    models() {
      return new Promise((resolve, reject) => {
        const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence']
        const p = spawn(env.claudeBin, args, { env: safeEnv(), stdio: ['pipe', 'pipe', 'ignore'], timeout: 15_000 })
        let out = ''
        p.stdout.on('data', (c) => (out += c))
        p.on('error', reject)
        p.on('close', () => {
          try {
            const line = out.split('\n').find((l) => l.includes('"control_response"'))!
            const list: Record<string, any>[] = JSON.parse(line).response.response.models
            resolve(list.filter((m) => m.value !== 'default').map((m) => ({
              value: m.value, name: m.resolvedModel ? modelLabel(m.resolvedModel) : m.displayName, efforts: m.supportedEffortLevels ?? [], isDefault: false,
            })))
          } catch {
            reject(new Error('claude did not list its models'))
          }
        })
        p.stdin.on('error', () => {})
        p.stdin.end('{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}\n')
      })
    },

    run<T>(req: AgentRequest): Promise<AgentResult<T>> {
      // No Factory secrets in the agent's environment; plan runs never fall back to a key by accident.
      const childEnv = safeEnv()

      return new Promise((resolve, reject) => {
        const proc = spawn(env.claudeBin, claudeArgs(req), { cwd: req.cwd, env: childEnv, detached: true })
        track(proc)
        const answer = readAnswer<T>(req, report)
        let settled = false
        let exitTimer: ReturnType<typeof setTimeout> | undefined
        const onAbort = () => {
          if (settled) return
          settled = true
          clearTimeout(exitTimer)
          killGroup(proc)
          reject(stopped())
        }
        if (req.signal?.aborted) queueMicrotask(onAbort)
        else req.signal?.addEventListener('abort', onAbort, { once: true })
        let buf = ''
        let err = ''

        const handle = (line: string) => {
          let ev: Record<string, any>
          try {
            ev = JSON.parse(line)
          } catch {
            return
          }
          answer.event(ev)
          // The answer is in. Don't wait on anything the agent left running in the background.
          if (ev.type === 'result') exitTimer ??= setTimeout(() => {
            req.onLog?.('status', 'The agent answered but left something running; Factory stopped it')
            finish(null)
          }, EXIT_GRACE_MS)
        }

        proc.stdout.on('data', (chunk) => {
          buf += chunk
          let nl: number
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line) handle(line)
          }
        })
        proc.stderr.on('data', (c) => (err += c))
        proc.on('error', (e) => {
          if (settled) return
          settled = true
          clearTimeout(exitTimer)
          reject(new Error(`could not start claude: ${e.message}`))
        })
        proc.on('close', (code) => finish(code))
        function finish(code: number | null) {
          if (settled) return
          settled = true
          clearTimeout(exitTimer)
          req.signal?.removeEventListener('abort', onAbort)
          // Also stops anything the agent started and left behind.
          killGroup(proc)
          if (buf.trim()) handle(buf.trim())
          try {
            resolve(answer.finish(code, err))
          } catch (e) {
            reject(e)
          }
        }

        // A CLI that exits before reading its prompt must not crash the server (EPIPE).
        proc.stdin.on('error', () => {})
        proc.stdin.end(req.prompt)
      })
    },
  }
}
