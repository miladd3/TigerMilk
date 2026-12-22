// Claude Code: ~/.claude/projects/<project>/<session>.jsonl (CLAUDE_CONFIG_DIR), with subagents' edits in
// <session>/subagents/*.jsonl. Edits are Edit, MultiEdit and Write tool calls.
import { lineDiff, MAX_PROMPT, parseJsonl, type Session, type SessionEdit } from './common.ts'

/** The user's own words in a Claude Code user message, or undefined for tool results and messages the CLI added. */
function claudePromptText(content: unknown): string | undefined {
  let text: string
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    if (content.some((c) => c?.type === 'tool_result')) return undefined
    text = content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n')
  } else return undefined
  text = text.trim()
  // A slash command: keep what the user typed, e.g. "/review PR 42".
  const cmd = text.match(/<command-name>([^<]*)<\/command-name>/)
  if (cmd) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()
    return `${cmd[1].trim()}${args ? ` ${args}` : ''}`
  }
  if (!text || text.startsWith('<') || text.startsWith('Caveat:') || text.startsWith('[Request interrupted')) return undefined
  return text
}

/** Edits in one Claude Code tool call. */
function claudeEdits(name: string, input: any): Omit<SessionEdit, 'prompt' | 'at'>[] {
  const file = typeof input?.file_path === 'string' ? input.file_path : undefined
  if (!file) return []
  if (name === 'Write' && typeof input.content === 'string') return [{ file, ...lineDiff('', input.content) }]
  if (name === 'Edit' && typeof input.new_string === 'string') return [{ file, ...lineDiff(String(input.old_string ?? ''), input.new_string) }]
  if (name === 'MultiEdit' && Array.isArray(input.edits))
    return input.edits.filter((e: any) => typeof e?.new_string === 'string').map((e: any) => ({ file, ...lineDiff(String(e.old_string ?? ''), e.new_string) }))
  return []
}

/** A Claude Code session log. `prompts: false` for a subagent's log, whose "prompt" is its task, not the user's. */
export function parseClaude(text: string, id = '', prompts = true): Session {
  const s: Session = { agent: 'claude', id, cwd: '', prompts: [], edits: [] }
  const pending = new Map<string, SessionEdit[]>()
  for (const o of parseJsonl(text)) {
    if (!s.cwd && typeof o.cwd === 'string') s.cwd = o.cwd
    if (!s.id && typeof o.sessionId === 'string') s.id = o.sessionId
    const content = o.message?.content
    if (o.type === 'user') {
      if (Array.isArray(content)) for (const c of content) {
        // The user turned an edit down, or it failed: it didn't happen.
        if (c?.type === 'tool_result' && c.is_error && pending.has(c.tool_use_id)) {
          const gone = pending.get(c.tool_use_id)!
          s.edits = s.edits.filter((e) => !gone.includes(e))
        }
      }
      if (prompts && !o.isMeta && !o.isSidechain && !o.isCompactSummary) {
        const t = claudePromptText(content)
        if (t) s.prompts.push({ text: t.slice(0, MAX_PROMPT), at: String(o.timestamp ?? '') })
      }
    } else if (o.type === 'assistant' && Array.isArray(content)) {
      for (const c of content) {
        if (c?.type !== 'tool_use') continue
        const edits = claudeEdits(c.name, c.input).map((e) => ({ ...e, prompt: s.prompts.length - 1, at: String(o.timestamp ?? '') }))
        if (!edits.length) continue
        s.edits.push(...edits)
        if (c.id) pending.set(c.id, edits)
      }
    }
  }
  return s
}
