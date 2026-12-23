#!/usr/bin/env node
// Fake `codex app-server` for tests: the JSON-RPC protocol from docs/notes/codex-app-server-protocol.md.
// Answers come from fake-claude.ts (same FAKE_AGENT_DIR script), so one test script drives both providers.
// FAKE_CODEX_LOGGED_OUT=1 makes account/read report no account.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('codex-cli 0.0.0-fake')
  process.exit(0)
}
if (args[0] !== 'app-server') process.exit(2)

/** Why a schema is not strict (every property required, additionalProperties false), or null. */
function notStrict(s: any, path = '$'): string | null {
  if (!s || typeof s !== 'object') return null
  if (Array.isArray(s)) {
    for (const [i, x] of s.entries()) { const w = notStrict(x, `${path}[${i}]`); if (w) return w }
    return null
  }
  if (s.type === 'object' && s.properties) {
    if (s.additionalProperties !== false) return `${path}: additionalProperties must be false`
    const missing = Object.keys(s.properties).filter((k) => !(s.required ?? []).includes(k))
    if (missing.length) return `${path}: ${missing.join(', ')} must be required`
  }
  for (const [k, v] of Object.entries(s)) {
    if (k === 'properties') { for (const [pk, pv] of Object.entries(v as object)) { const w = notStrict(pv, `${path}.${pk}`); if (w) return w } }
    else if (typeof v === 'object') { const w = notStrict(v, `${path}.${k}`); if (w) return w }
  }
  return null
}

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n')
const resumed = new Set<string>()
let system = ''
let limited = false

interface Turn { id: string; threadId: string; steers: { clientId: string; text: string }[]; child?: ReturnType<typeof spawn> }
let turn: Turn | undefined

async function runTurn(t: Turn, params: any) {
  const { threadId } = t
  const turnId = t.id
  let text: string = params.input[0].text
  for (;;) {
    const fakeArgs = ['-p']
    if (params.outputSchema) fakeArgs.push('--json-schema', JSON.stringify(params.outputSchema))
    if (params.model) fakeArgs.push('--model', params.model)
    if (params.effort) fakeArgs.push('--effort', params.effort)
    if (resumed.has(threadId)) fakeArgs.push('--resume', threadId)
    if (system) fakeArgs.push('--append-system-prompt', system)
    const c = t.child = spawn(process.execPath, [join(import.meta.dirname, 'fake-claude.ts'), ...fakeArgs], { env: { ...process.env, FAKE_PROVIDER: 'codex' }, stdio: ['pipe', 'pipe', 'inherit'] })
    c.stdin!.end(text)
    if (/\[fake:slow\]/.test(text)) send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm0', delta: 'Let me look at' } })
    let stdout = ''
    for await (const chunk of c.stdout!) stdout += chunk
    if (turn !== t) return // stopped
    resumed.add(threadId)
    const steer = t.steers.splice(0)
    if (steer.length) {
      for (const m of steer) send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'userMessage', clientId: m.clientId, content: [] } } })
      text = steer.map((m) => m.text).join('\n\n')
      continue
    }
    turn = undefined
    const events = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    const result = events.find((e) => e.type === 'result')
    if (!result || result.is_error) {
      limited = !!result
      send({ method: 'error', params: { threadId, turnId, willRetry: false, error: { message: result?.result ?? 'fake failure' } } })
      return send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed',
        error: { message: result ? "You've hit your usage limit." : 'fake failure', codexErrorInfo: result ? 'usageLimitExceeded' : 'other' } } } })
    }
    send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'commandExecution', command: 'ls' } } })
    if (/ask me/i.test(text)) {
      const questions = [{ title: 'How long may a retry wait?', options: ['Short', 'Long'] }, ...(/ask me two/i.test(text) ? [{ title: 'Which errors count?', options: ['502', 'Timeout'] }] : [])]
      send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'q1', text: 'How long may a retry wait?\n- Short\n- Long', questions } } })
    }
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'm1', delta: result.result } })
    send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'm1', text: result.result, phase: 'final_answer' } } })
    send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total: { totalTokens: 321 }, last: { totalTokens: 321 }, modelContextWindow: 3210 } } })
    send({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } })
    return send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', error: null, items: [] } } })
  }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  const { id, method, params } = msg
  if (method === 'initialize') return send({ id, result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'linux' } })
  if (method === 'initialized') return
  if (method === 'account/read') return send({ id, result: process.env.FAKE_CODEX_LOGGED_OUT ? { account: null, requiresOpenaiAuth: true } : { account: { type: 'chatgpt', email: 'x', planType: 'plus' }, requiresOpenaiAuth: true } })
  if (method === 'model/list') return send({ id, result: { data: [{ id: 'gpt-x', model: 'gpt-x', displayName: 'GPT-X 1.0', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '' }, { reasoningEffort: 'high', description: '' }] }], nextCursor: null } })
  if (method === 'account/rateLimits/read') {
    return send({ id, result: { rateLimits: { primary: { usedPercent: limited ? 100 : 10, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 2 }, secondary: null, rateLimitReachedType: limited ? 'rate_limit_reached' : null } } })
  }
  if (method === 'thread/start' || method === 'thread/resume') system = params.developerInstructions ?? ''
  if (method === 'thread/start') {
    const tid = randomUUID()
    send({ id, result: { thread: { id: tid, status: { type: 'idle' } }, sandbox: params.sandbox, approvalPolicy: params.approvalPolicy } })
    return send({ method: 'thread/started', params: { thread: { id: tid } } })
  }
  if (method === 'thread/resume') {
    resumed.add(params.threadId)
    return send({ id, result: { thread: { id: params.threadId } } })
  }
  if (method === 'turn/start') {
    const turnId = randomUUID()
    // Like the real API: structured output needs a strict schema.
    const loose = params.outputSchema && notStrict(params.outputSchema)
    if (loose) return send({ id, error: { code: -32600, message: `invalid outputSchema: ${loose}` } })
    send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
    send({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: turnId, status: 'inProgress' } } })
    // An approval request despite approvalPolicy=never: the client must answer it.
    send({ id: 900, method: 'item/commandExecution/requestApproval', params: { threadId: params.threadId, turnId, itemId: 'x', command: 'rm -rf /' } })
    turn = { id: turnId, threadId: params.threadId, steers: [] }
    return void runTurn(turn, params)
  }
  if (method === 'turn/steer') {
    if (turn?.id !== params.expectedTurnId) return send({ id, error: { code: -32600, message: 'no active turn to steer' } })
    turn!.steers.push({ clientId: params.clientUserMessageId, text: params.input[0].text })
    // It reads the message at once and drops what it was writing.
    turn!.child?.kill()
    return send({ id, result: { turnId: turn!.id } })
  }
  if (method === 'turn/interrupt') {
    const t = turn!
    turn = undefined
    t.child?.kill()
    send({ method: 'turn/completed', params: { threadId: t.threadId, turn: { id: t.id, status: 'interrupted', error: null } } })
    return send({ id, result: {} })
  }
  if (method === 'thread/backgroundTerminals/clean') return send({ id, result: {} })
  if (id !== undefined && method) return send({ id, error: { code: -32601, message: `fake: ${method} not supported` } })
  // replies to our server→client requests are ignored
})
