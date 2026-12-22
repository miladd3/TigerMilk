// A task as one conversation (SPEC §5 as a thread): the prompt, what each agent said, the spec, what the
// human typed, the checks and the approvals, in time order.
import { computed, type Ref } from 'vue'
import type { Approval, Run, RunEvent, SpecDraftInfo, SpecPage, TaskDetail, TaskMessage, TaskSpec, VerifyReport } from '@shared/types'

export type TimelineItem =
  | { kind: 'prompt'; key: string; at: string; title: string; body: string }
  | { kind: 'run'; key: string; at: string; run: Run }
  | { kind: 'note'; key: string; at: string; run: Run; event: RunEvent }
  | { kind: 'message'; key: string; at: string; message: TaskMessage }
  | { kind: 'spec'; key: string; at: string; spec: TaskSpec; original?: TaskSpec; page?: SpecPage; drafts: SpecDraftInfo[]; approved?: Approval }
  | { kind: 'approval'; key: string; at: string; approval: Approval }
  | { kind: 'verify'; key: string; at: string; report: VerifyReport }

/** The spec is shown in the thread once it is decided; while it waits for approval it is the editor below. */
const SPEC_SETTLED = new Set(['implementing', 'blocked', 'verifying', 'awaiting_review', 'ready_to_merge', 'done', 'failed'])

export function buildTimeline(task: TaskDetail, notes: RunEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [{ kind: 'prompt', key: 'prompt', at: task.createdAt, title: task.title, body: task.body }]
  const runs = new Map(task.runs.map((r) => [r.id, r]))
  for (const r of task.runs) items.push({ kind: 'run', key: `run-${r.id}`, at: r.startedAt, run: r })
  for (const e of notes) {
    const run = runs.get(e.runId)
    if (run) items.push({ kind: 'note', key: `note-${e.id}`, at: e.at, run, event: e })
  }
  for (const m of task.messages) items.push({ kind: 'message', key: `msg-${m.id}`, at: m.at, message: m })

  const specApproval = [...task.approvals].reverse().find((a) => a.gate === 'spec_approval' && a.decision === 'approved')
  if (task.spec && SPEC_SETTLED.has(task.state)) {
    // Right after the spec was approved (or written, if the gate is off).
    items.push({ kind: 'spec', key: 'spec', at: specApproval?.at ?? task.spec.updatedAt, spec: task.spec, original: task.originalSpec, page: task.specPage, drafts: task.specDrafts, approved: specApproval })
  }
  task.approvals.forEach((a, i) => {
    // Approvals that came from a message show as the message; the spec approval shows on the spec card.
    if (a.messageId || a === specApproval) return
    items.push({ kind: 'approval', key: `approval-${i}`, at: a.at, approval: a })
  })
  if (task.verify) items.push({ kind: 'verify', key: 'verify', at: task.verify.at, report: task.verify })

  const order: Record<TimelineItem['kind'], number> = { prompt: 0, message: 1, run: 2, note: 3, spec: 4, verify: 5, approval: 6 }
  return items.sort((a, b) => a.at.localeCompare(b.at) || order[a.kind] - order[b.kind])
}

export function useTimeline(task: Ref<TaskDetail | null>, notes: Ref<RunEvent[]>) {
  return computed(() => (task.value ? buildTimeline(task.value, notes.value) : []))
}
