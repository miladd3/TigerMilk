// The Build stage: an agent writes the code in the task's own worktree, and TigerMilk commits it.
import * as prompts from '../shared/prompts.ts'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import { notify } from '../shared/events.ts'
import type { AgentRequest } from '../agents/types.ts'
import { draftRow, taskText, specText } from './spec.ts'
import type { Outcome, Setup } from './stages.ts'
import { type TaskRow, type RunRow, taskRow, patchTask, setState, log, addFeedback } from './store.ts'
import { committed, ensureWorktree, revertLocked } from './worktree.ts'

const IMPLEMENT_SCHEMA = {
  type: 'object', required: ['status', 'summary'],
  properties: {
    status: { type: 'string', enum: ['done', 'question'] },
    question: { type: 'string' },
    summary: { type: 'string' },
  },
}

/** What the agent gets: the approved spec, its page, and what to fix. */
export async function buildRequest(r: RunRow, t: TaskRow, repoPath: string, { cfg, prompts: set }: Setup, fb: string): Promise<AgentRequest> {
  // The approved page goes along once; a resumed session has read it already.
  const page = r.session_id ? null : draftRow(t.id)?.page
  const wt = await ensureWorktree(t, repoPath, cfg)
  return {
    cwd: wt, tools: 'edit', schema: IMPLEMENT_SCHEMA,
    ...prompts.fill(set, 'implement', {
      spec: specText(t.id) ?? taskText(t), feedback: fb,
      page: page ? `The page that explained this spec to the human. Follow its design; where it differs from the spec above, the spec wins:\n<page>\n${pageForBuild(page)}\n</page>` : '',
      checks: cfg.verify.commands.length ? `TigerMilk will run these checks afterwards: ${cfg.verify.commands.join('; ')}.` : '',
    }),
  }
}

/** Commit what the agent did, or stop when it has a question. */
export async function finishBuild(id: number, runId: number, set: prompts.PromptSet, data: any, text: string): Promise<Outcome> {
  const t = taskRow(id)
  if (data?.status === 'question' && data.question) {
    setState(id, 'blocked', { question: String(data.question) })
    notify('Agent has a question', `#${id} ${t.title}: ${data.question}`, id)
    return { then: 'wait' }
  }
  const repo = repos.byId(t.repo_id)
  if (data?.summary) log(runId, 'text', String(data.summary))

  // "Don't touch": changes to locked paths are reverted and the agent is told to do without them.
  const hits = await revertLocked(runId, t)
  if (hits.length) {
    const cfg = await repos.config(repo.path)
    const attempts = t.attempts + 1
    if (attempts > cfg.limits.max_retries) {
      setState(id, 'failed', { attempts, error: `The agent kept changing locked paths (${hits.join(', ')}). Unlock them on the spec, or retry with a hint.` })
      notify('Task failed', `#${id} ${t.title}: kept changing locked paths`, id)
      return { then: 'wait' }
    }
    addFeedback(id, `You changed paths the human locked ("Don't touch"): ${hits.join(', ')}. TigerMilk reverted those changes. Do the task without changing them. If that is impossible, stop and ask the human (status "question").`)
    patchTask(id, { attempts })
    return { then: 'again' }
  }

  const sha = await git.commitAll(t.worktree!, prompts.text(set, 'commit', { title: t.title, summary: data?.summary ?? text.slice(0, 500), id: String(id) }))
  if (sha) committed(runId, sha)
  const head = await git.resolveSha(t.worktree!, 'HEAD')
  if (head === (await git.resolveSha(repo.path, t.base))) throw new Error('the agent finished without changing any files')
  return { then: 'next' }
}

/** The page for the agent that builds it: the styling is of no use there. */
function pageForBuild(page: string): string {
  return page.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '').trim()
}
