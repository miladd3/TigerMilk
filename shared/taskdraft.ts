import type { HandoffDraft } from './types.ts'

/** The task an agent wrote in its reply: a `tigermilk-task` block (server/prompts/discussion.md) with a title line and a body. */
export function splitTask(reply: string): { text: string; task?: HandoffDraft } {
  const m = reply.match(/^(`{3,})(?:tigermilk|factory)-task[ \t]*\n\s*(.+)\n?([\s\S]*?)\n?^\1[ \t]*$/m)
  if (!m) return { text: reply }
  return { text: reply.replace(m[0], () => '').trim(), task: { title: m[2].replace(/^#+ /, '').trim(), body: m[3].trim() } }
}
