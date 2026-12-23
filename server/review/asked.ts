// What the human asked the agents that wrote a change, and which ask wrote which lines. No AI here.
// A task: its text and the messages on it, matched to the commits TigerMilk made after each run.
// Anything else: the agents' own session logs on this machine (server/review/sessions).
import * as db from '../shared/db.ts'
import * as git from '../shared/git.ts'
import { join } from 'node:path'
import { env } from '../shared/env.ts'
import { parseBlocks, splitDiff } from './blocks.ts'
import { attribute, readSessions, repoCheck, sessionsOff, type Attribution, type DiffFile, type Session } from './sessions/index.ts'
import type { ProviderName } from '../../shared/types.ts'

export const NOTHING: Attribution = { prompts: [], files: new Map() }

/** Never fails: without an answer the review just doesn't show it. */
export async function findAsked(r: { repo: string; baseSha: string; headSha: string; taskId?: number; files: DiffFile[] }): Promise<Attribution> {
  if (!r.files.length) return NOTHING
  try {
    if (r.taskId) return attribute(await taskSessions(r.taskId, r.repo), r.repo, r.files)
    if (sessionsOff()) return NOTHING
    // Sessions from a day before the change's base commit on: older ones can't have written it.
    const since = (await git.commitTime(r.repo, r.baseSha)) - 24 * 3600_000
    const sessions = await readSessions({
      repo: r.repo, since, names: r.files.map((f) => f.path), check: repoCheck(r.repo, r.headSha),
      // What TigerMilk sent the agent of a task is not what the human typed.
      skip: (cwd) => cwd.startsWith(join(env.worktreeDir, 'task-')),
    })
    return attribute(sessions.map(discussionWords), r.repo, r.files)
  } catch (e) {
    console.error('[asked]', (e as Error).message)
    return NOTHING
  }
}

/** Asks between two commits went into the same run, so they count as one. */
async function taskSessions(taskId: number, repo: string): Promise<Session[]> {
  const t = db.get<{ title: string; body: string; created_at: string }>('SELECT title, body, created_at FROM tasks WHERE id = ?', taskId)
  const commits = db.all<{ sha: string; agent: ProviderName; at: string }>('SELECT sha, agent, at FROM task_commits WHERE task_id = ? ORDER BY at, rowid', taskId)
  if (!t || !commits.length) return []
  const asks = [
    { text: [t.title, t.body].filter(Boolean).join('\n\n'), at: t.created_at },
    ...db.all<{ text: string; at: string }>('SELECT text, at FROM task_messages WHERE task_id = ?', taskId),
    // Changes asked for with a button. (One typed as a message is in task_messages.)
    ...db.all<{ text: string; at: string }>(`SELECT comment AS text, at FROM approvals WHERE task_id = ? AND decision = 'changes_requested'
      AND message_id IS NULL AND comment IS NOT NULL`, taskId),
  ].sort((a, b) => a.at.localeCompare(b.at))

  const s: Session = { agent: commits[0].agent, id: `task-${taskId}`, cwd: repo, prompts: [], edits: [] }
  let next = 0
  for (const c of commits) {
    const since = asks.slice(next).filter((a) => a.at <= c.at)
    next += since.length
    if (since.length) s.prompts.push({ text: since.map((a) => a.text).join('\n\n'), at: since[0].at })
    // The commit can be gone, e.g. after a rebase by hand.
    const diff = await git.commitDiff(repo, c.sha).catch(() => '')
    for (const [file, part] of splitDiff(diff)) {
      const blocks = parseBlocks(part)
      const lines = (side: 'added' | 'removed') => blocks.flatMap((b) => b[side]).map((l) => l.trim())
      s.edits.push({ file, added: lines('added'), removed: lines('removed'), prompt: s.prompts.length - 1, at: c.at })
    }
  }
  return [s]
}

/** The log of a discussion has what TigerMilk sent, with its own notes around it: show what the human typed. */
function discussionWords(s: Session): Session {
  const d = db.get<{ id: number }>('SELECT id FROM discussions WHERE session_id = ?', s.id)
  if (!d) return s
  const said = db.all<{ text: string }>("SELECT text FROM discussion_messages WHERE discussion_id = ? AND role = 'you' ORDER BY id", d.id).map((m) => m.text)
  return { ...s, prompts: s.prompts.map((p) => {
    // A new session starts with the talk so far; what counts is what was new.
    const sent = p.text.split('\nWhat they say now:\n').at(-1)!
    const own = said.filter((m) => sent.includes(m))
    return own.length ? { ...p, text: own.join('\n\n') } : p
  }) }
}
