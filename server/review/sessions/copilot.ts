// GitHub Copilot in VS Code: <VS Code User folder>/workspaceStorage/<hash>/chatSessions/<id>.json (one JSON object,
// VS Code before 1.109) or .jsonl (a log of changes to that object, 1.109 on), and empty-window chats in
// globalStorage/emptyWindowChatSessions. Edits are textEditGroup response parts (new text only) and agent tool calls
// (replace_string_in_file, create_file, apply_patch, …). Newer Copilot versions may also keep
// workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/<id>.jsonl, an event log like the Copilot CLI's
// (~/.copilot/session-state). The format isn't documented, so every field is read leniently.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lineDiff, lines, MAX_PROMPT, parseJsonl, significant, strings, type Session, type SessionEdit } from './common.ts'
import { parsePatch } from './patch.ts'

/** A path from a VS Code URI: a string ("file:///…") or a URI object ({ fsPath, path, scheme }). */
function uriPath(u: unknown): string | undefined {
  if (typeof u === 'string') {
    if (u.startsWith('file:')) try { return fileURLToPath(u) } catch { return undefined }
    const m = u.match(/^[a-z][\w+.-]*:\/\/[^/]*(\/.*)$/i) // vscode-remote://ssh-remote+box/home/me/x → /home/me/x
    return m ? decodeURIComponent(m[1]) : u
  }
  if (u && typeof u === 'object') {
    const o = u as { fsPath?: unknown; path?: unknown; external?: unknown }
    if (typeof o.fsPath === 'string') return o.fsPath
    if (typeof o.path === 'string') return decodeURIComponent(o.path)
    if (typeof o.external === 'string') return uriPath(o.external)
  }
  return undefined
}

/** The folder a VS Code workspace storage folder belongs to, from its workspace.json. */
export function workspaceFolder(dir: string): string {
  try {
    const w = JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8'))
    return uriPath(w.folder) ?? ''
  } catch { return '' }
}

/** The VS Code User folders on this machine: VS Code, Insiders, VSCodium, and VS Code servers (remote SSH, WSL). */
export function vscodeUserDirs(): string[] {
  const set = process.env.TIGERMILK_VSCODE_USER
  if (set) return set.split(delimiter).filter(Boolean)
  const home = homedir()
  const roots = process.platform === 'darwin' ? [join(home, 'Library', 'Application Support')]
    : process.platform === 'win32' ? [process.env.APPDATA ?? join(home, 'AppData', 'Roaming')]
    : [process.env.XDG_CONFIG_HOME ?? join(home, '.config')]
  const apps = ['Code', 'Code - Insiders', 'VSCodium']
  return [
    ...roots.flatMap((r) => apps.map((a) => join(r, a, 'User'))),
    join(home, '.vscode-server', 'data', 'User'), join(home, '.vscode-server-insiders', 'data', 'User'),
  ].filter((d) => existsSync(d))
}

/** Replays a VS Code chat session's change log (kind 0 set all, 1 set at k, 2 push v at k from index i, 3 delete k). */
export function replayChatLog(text: string): any {
  let root: any = {}
  const at = (k: unknown[], make: boolean) => {
    let o = root
    for (const key of k.slice(0, -1)) {
      if (o[key as any] == null) { if (!make) return undefined; o[key as any] = {} }
      o = o[key as any]
    }
    return o
  }
  for (const op of parseJsonl(text)) {
    const k: unknown[] = Array.isArray(op.k) ? op.k : []
    if (op.kind === 0) root = op.v ?? {}
    else if (op.kind === 1 && k.length) { const o = at(k, true); o[k[k.length - 1] as any] = op.v }
    else if (op.kind === 2) {
      const o = k.length ? at(k, true) : undefined
      const last = k[k.length - 1] as any
      const arr = k.length ? (Array.isArray(o[last]) ? o[last] : (o[last] = [])) : undefined
      if (!arr) continue
      if (typeof op.i === 'number') arr.length = Math.min(arr.length, op.i)
      if (Array.isArray(op.v)) arr.push(...op.v)
    } else if (op.kind === 3 && k.length) {
      const o = at(k, false)
      if (o) Array.isArray(o) ? o.splice(Number(k[k.length - 1]), 1) : delete o[k[k.length - 1] as any]
    }
  }
  return root
}

/** Edits in one Copilot agent tool call, by its name and arguments. Absolute paths, or relative to `cwd`. */
function copilotToolEdits(name: string, args: any): Omit<SessionEdit, 'prompt' | 'at'>[] {
  if (typeof args === 'string') try { args = JSON.parse(args) } catch { return /Begin Patch/.test(args) ? copilotToolEdits('apply_patch', { input: args }) : [] }
  if (!args || typeof args !== 'object') return []
  const file = uriPath(args.filePath ?? args.path ?? args.uri)
  switch (name) {
    case 'replace_string_in_file':
    case 'edit_file_replace':
      return file && typeof args.newString === 'string' ? [{ file, ...lineDiff(String(args.oldString ?? ''), args.newString) }] : []
    case 'multi_replace_string_in_file':
      return (Array.isArray(args.replacements) ? args.replacements : []).flatMap((r: any) => copilotToolEdits('replace_string_in_file', r))
    case 'create_file':
      return file && typeof args.content === 'string' ? [{ file, ...lineDiff('', args.content) }] : []
    case 'insert_edit_into_file':
    case 'edit_file':
      // The new code, with "...existing code..." standing for what didn't change.
      return file && typeof (args.code ?? args.content) === 'string'
        ? [{ file, added: lines(args.code ?? args.content).filter((l) => significant(l) && !/existing code/i.test(l)), removed: [], noRemoved: true }] : []
    case 'apply_patch':
      return typeof (args.input ?? args.patch) === 'string' ? parsePatch(args.input ?? args.patch) : []
    default:
      return []
  }
}

/** The tool call failed: its result says so. */
const failed = (result: unknown) => strings(result).slice(0, 3).some((s) => /^\s*(ERROR|Error:|Applying patch failed)/.test(s))

/** A Copilot chat from VS Code's chatSessions folder: one JSON object, or the .jsonl change log of one. */
export function parseCopilotChat(text: string, id = '', cwd = ''): Session {
  let root: any
  try { root = JSON.parse(text) } catch { root = undefined }
  if (!root || typeof root.kind === 'number') root = replayChatLog(text)
  const s: Session = { agent: 'copilot', id: String(root.sessionId ?? id), cwd, prompts: [], edits: [] }
  for (const req of Array.isArray(root.requests) ? root.requests : []) {
    if (!req || req.isCanceled === true && !req.response?.length) continue
    const msg = typeof req.message === 'string' ? req.message : req.message?.text
    const at = typeof req.timestamp === 'number' ? new Date(req.timestamp).toISOString() : String(req.timestamp ?? '')
    if (typeof msg === 'string' && msg.trim()) s.prompts.push({ text: msg.trim().slice(0, MAX_PROMPT), at })
    const prompt = s.prompts.length - 1
    // Edit parts: new text only, with the range it replaced.
    for (const part of Array.isArray(req.response) ? req.response : []) {
      if (part?.kind !== 'textEditGroup') continue
      const file = uriPath(part.uri)
      const added = (Array.isArray(part.edits) ? part.edits.flat(2) : [])
        .flatMap((e: any) => (typeof e?.text === 'string' ? lines(e.text).filter(significant) : []))
      if (file && added.length) s.edits.push({ file, added, removed: [], noRemoved: true, prompt, at })
    }
    // Agent mode's tool calls: they carry what was replaced too.
    const meta = req.result?.metadata ?? {}
    const results = meta.toolCallResults ?? {}
    for (const round of Array.isArray(meta.toolCallRounds) ? meta.toolCallRounds : []) {
      for (const call of Array.isArray(round?.toolCalls) ? round.toolCalls : []) {
        if (!call?.name || failed(results[call.id])) continue
        for (const e of copilotToolEdits(call.name, call.arguments)) s.edits.push({ ...e, prompt, at })
      }
    }
  }
  return s
}

/** A Copilot event log: GitHub.copilot-chat/transcripts in VS Code, or the Copilot CLI's session-state. */
export function parseCopilotEvents(text: string, id = '', cwd = ''): Session {
  const s: Session = { agent: 'copilot', id, cwd, prompts: [], edits: [] }
  const pending = new Map<string, SessionEdit[]>()
  for (const o of parseJsonl(text)) {
    const d = o.data ?? {}
    const at = String(o.timestamp ?? '')
    if (o.type === 'session.start') {
      s.id ||= String(d.sessionId ?? '')
      s.cwd ||= String(d.context?.cwd ?? d.cwd ?? '')
    } else if (o.type === 'user.message') {
      const t = [d.content, d.text, d.message, d.prompt].find((x) => typeof x === 'string')?.trim()
      if (t && !t.startsWith('<')) s.prompts.push({ text: t.slice(0, MAX_PROMPT), at })
    } else if (o.type === 'tool.execution_start') {
      const name = String(d.toolName ?? d.name ?? d.tool ?? '')
      const edits = copilotToolEdits(name, d.arguments ?? d.args ?? d.input ?? d.parameters)
        .map((e) => ({ ...e, prompt: s.prompts.length - 1, at }))
      s.edits.push(...edits)
      const callId = d.toolCallId ?? d.callId ?? d.id
      if (callId && edits.length) pending.set(String(callId), edits)
    } else if (o.type === 'tool.execution_complete' && d.success === false) {
      const gone = pending.get(String(d.toolCallId ?? d.callId ?? d.id))
      if (gone) s.edits = s.edits.filter((e) => !gone.includes(e))
    }
  }
  return s
}
