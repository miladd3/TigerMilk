// The run queue (SPEC §8.2). Interactive work (Ask, explanations) has its own slots and never waits
// behind background runs. Background runs wait for a free slot (max_parallel_runs), for the provider
// to come out of a limit pause, and stop starting once usage reaches reserve_for_review.
// Discussions (SPEC §6.5) have slots of their own: the human waits for them, but they can take minutes.
import * as usage from './usage.ts'
import { env } from '../shared/env.ts'
import { emit } from '../shared/events.ts'
import { LimitError } from './types.ts'
import type { ProviderName } from '../../shared/types.ts'

export type Priority = 'interactive' | 'discussion' | 'background'

export interface Job<T> {
  priority: Priority
  provider: ProviderName
  /** Background only: the repo's max_parallel_runs and reserve_for_review (0..100). */
  maxParallel?: number
  reserve?: number
  /** Only runs commands: the plan's pause and reserve don't apply. */
  noAgent?: boolean
  start: () => Promise<T>
}

interface Waiting {
  job: Job<unknown>
  resolve: (v: unknown) => void
  reject: (e: unknown) => void
}

const waiting: Waiting[] = []
const running = { interactive: new Map<ProviderName, number>(), discussion: new Map<ProviderName, number>(), background: new Map<ProviderName, number>() }
const slots = { interactive: env.maxInteractive, discussion: env.maxDiscussions }
const total = (p: Priority) => [...running[p].values()].reduce((a, b) => a + b, 0)
let timer: ReturnType<typeof setTimeout> | undefined

/** Why a background job can't start now, or null if it can. */
export function blockedReason(job: Job<unknown>): string | null {
  const paused = job.noAgent ? undefined : usage.pausedUntil(job.provider)
  if (paused) return `paused until ${new Date(paused).toISOString()}`
  if (total('background') >= (job.maxParallel ?? 2)) return 'all background slots busy'
  if (!job.noAgent) {
    const u = usage.utilization(job.provider)
    if (u && u.value >= (job.reserve ?? 85)) return `usage ${Math.round(u.value)}% is at the review reserve`
  }
  return null
}

function launch(w: Waiting) {
  const map = running[w.job.priority]
  map.set(w.job.provider, (map.get(w.job.provider) ?? 0) + 1)
  emit({ type: 'usage' })
  w.job.start().then(w.resolve, w.reject).finally(() => {
    map.set(w.job.provider, (map.get(w.job.provider) ?? 1) - 1)
    emit({ type: 'usage' })
    pump()
  })
}

export function pump() {
  clearTimeout(timer)
  // Interactive first, in arrival order.
  for (let i = 0; i < waiting.length; ) {
    const w = waiting[i]
    const p = w.job.priority
    if (p !== 'background' && total(p) < slots[p]) {
      waiting.splice(i, 1)
      launch(w)
    } else i++
  }
  for (let i = 0; i < waiting.length; ) {
    const w = waiting[i]
    if (w.job.priority === 'background' && blockedReason(w.job) === null) {
      waiting.splice(i, 1)
      launch(w)
    } else i++
  }
  // Re-check later: pauses end and usage windows reset without any other event.
  if (waiting.some((w) => w.job.priority === 'background')) timer = setTimeout(pump, 15_000)
}

export function schedule<T>(job: Job<T>): Promise<T> {
  if (job.priority !== 'background') {
    // The user is waiting: say so now instead of queueing behind a limit pause.
    const paused = usage.pausedUntil(job.provider)
    if (paused) return Promise.reject(new LimitError(`${job.provider} is paused for the plan limit until ${new Date(paused).toLocaleTimeString()}`, paused))
  }
  return new Promise<T>((resolve, reject) => {
    waiting.push({ job: job as Job<unknown>, resolve: resolve as (v: unknown) => void, reject })
    pump()
  })
}

usage.onUsageChange(() => setImmediate(pump))

export function stats(p: ProviderName) {
  return {
    runningBackground: running.background.get(p) ?? 0,
    runningInteractive: (running.interactive.get(p) ?? 0) + (running.discussion.get(p) ?? 0),
    queued: waiting.filter((w) => w.job.provider === p).length,
  }
}
