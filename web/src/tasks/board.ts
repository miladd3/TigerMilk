// Where a task stands on the board. No other imports than types, so test/unit can load it.
import type { TaskListItem } from '../../../shared/types.ts'

export type BoardColumn = 'backlog' | 'spec' | 'build' | 'review' | 'done'

/** The column of a task. One that stopped (a question, a failure) stays in the stage where that happened. */
export function columnOf(t: Pick<TaskListItem, 'state' | 'run' | 'pr'>): BoardColumn {
  switch (t.state) {
    case 'backlog': return 'backlog'
    case 'speccing':
    case 'awaiting_spec_approval': return 'spec'
    case 'implementing':
    case 'verifying':
    case 'blocked': return 'build'
    case 'awaiting_review':
    case 'ready_to_merge': return 'review'
    case 'done': return 'done'
    case 'failed':
      if (t.run?.stage === 'spec') return 'spec'
      // Every run went well and there is a PR: it was closed without merging.
      return t.pr && t.run?.status === 'done' ? 'review' : 'build'
  }
}
