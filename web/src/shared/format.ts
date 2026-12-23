// Small display helpers.
import type { MessageEffect, RunStage, TaskState } from '@shared/types'

export function clock(ms: number): string {
  const d = new Date(ms)
  const sameDay = d.toDateString() === new Date().toDateString()
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return sameDay ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

export function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/** 950, 3.8k, 1.2M */
export function count(n: number): string {
  return n < 1000 ? String(n) : n < 999_950 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(1)}M`
}

/** 12s, 1m 3s */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

export const STATE_LABEL: Record<TaskState, string> = {
  backlog: 'Backlog',
  speccing: 'Writing spec',
  awaiting_spec_approval: 'Spec to approve',
  implementing: 'Implementing',
  verifying: 'Verifying',
  awaiting_review: 'Ready for review',
  ready_to_merge: 'Ready to merge',
  done: 'Done',
  blocked: 'Question for you',
  failed: 'Failed',
}

/** States where the task waits for the human. */
export const NEEDS_YOU: TaskState[] = ['awaiting_spec_approval', 'blocked', 'awaiting_review', 'ready_to_merge', 'failed']

/** What the human does next on a task that waits for them. */
export const ACTION_LABEL: Partial<Record<TaskState, string>> = {
  awaiting_spec_approval: 'Approve spec',
  blocked: 'Answer',
  awaiting_review: 'Review',
  ready_to_merge: 'Merge',
  failed: 'Failed',
}

/** A prompt typed on the home page → a task title (its first line, shortened) and the full text as details. */
export function splitPrompt(text: string): { title: string; body: string } {
  const t = text.trim()
  const first = t.split('\n')[0].trim()
  const title = first.length > 100 ? `${first.slice(0, 97).replace(/\s+\S*$/, '')}…` : first
  return { title, body: title === t ? '' : t }
}

/** What a message typed on a task did (MessageEffect). */
export const EFFECT_LABEL: Record<MessageEffect, string> = {
  steer: 'Sent to the agent while it worked',
  spec_changes: 'Asked for a new spec',
  answer: 'Answered the agent',
  code_changes: 'Sent the code back for changes',
  retry: 'Retried with this',
}

/** States where an agent is working on the task. */
export const WORKING: TaskState[] = ['speccing', 'implementing', 'verifying']

/** Name of a run's stage; a step of the repo's own goes by the name it has in tigermilk.yaml. */
export function stageLabel(stage: RunStage): string {
  return stage === 'spec' ? 'Spec' : stage === 'implement' ? 'Build' : stage === 'verify' ? 'Checks' : stage.replace(/^step:/, '')
}
