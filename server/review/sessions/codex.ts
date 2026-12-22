// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (CODEX_HOME). Edits are apply_patch calls.
import { MAX_PROMPT, parseJsonl, strings, type Session } from './common.ts'
import { parsePatch } from './patch.ts'

/** A Codex session log (rollout file). */
export function parseCodex(text: string, id = ''): Session {
  const s: Session = { agent: 'codex', id, cwd: '', prompts: [], edits: [] }
  const items = parseJsonl(text)
  // Newer logs have the user's words as `user_message` events; the `message` items also hold context Codex adds.
  const hasEvents = items.some((o) => o.type === 'event_msg' && o.payload?.type === 'user_message')
  const seen = new Set<string>()
  for (const o of items) {
    const p = o.payload ?? {}
    if (o.type === 'session_meta') {
      s.cwd ||= String(p.cwd ?? '')
      s.id ||= String(p.id ?? '')
      continue
    }
    if (o.type === 'turn_context' && typeof p.cwd === 'string') s.cwd ||= p.cwd
    let prompt: string | undefined
    if (hasEvents && o.type === 'event_msg' && p.type === 'user_message') prompt = String(p.message ?? '')
    if (!hasEvents && o.type === 'response_item' && p.type === 'message' && p.role === 'user')
      prompt = (p.content ?? []).filter((c: any) => c?.type === 'input_text').map((c: any) => c.text).join('\n')
    if (prompt !== undefined) {
      const t = prompt.trim()
      if (t && !t.startsWith('<')) s.prompts.push({ text: t.slice(0, MAX_PROMPT), at: String(o.timestamp ?? '') })
      continue
    }
    if (o.type !== 'response_item' || !/call$/.test(String(p.type ?? '')) || /output$/.test(String(p.type))) continue
    for (const str of strings(p)) {
      for (const m of str.matchAll(/\*\*\* Begin Patch[\s\S]*?\*\*\* End Patch/g)) {
        if (seen.has(m[0] + o.timestamp)) continue // the same patch, inside the JSON and as a parsed string
        seen.add(m[0] + o.timestamp)
        for (const e of parsePatch(m[0])) s.edits.push({ ...e, prompt: s.prompts.length - 1, at: String(o.timestamp ?? '') })
      }
    }
  }
  return s
}
