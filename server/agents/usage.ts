// Plan usage per provider (SPEC §8.2): utilization from the CLI when it reports it, else an estimate
// from tokens in the current window; and the "paused until" state after a limit hit.
import * as db from '../shared/db.ts'
import { env } from '../shared/env.ts'
import { emit } from '../shared/events.ts'
import { backoff } from './limits.ts'
import type { UsageSample } from './types.ts'
import type { ProviderName } from '../../shared/types.ts'

const WINDOW_MS = 5 * 3_600_000

interface Row {
  provider: string
  utilization: number | null
  resets_at: number | null
  paused_until: number | null
  backoff_step: number
}

function row(p: ProviderName): Row {
  return db.get<Row>('SELECT * FROM usage WHERE provider = ?', p) ?? { provider: p, utilization: null, resets_at: null, paused_until: null, backoff_step: 0 }
}

function save(r: Row) {
  db.run(
    'INSERT OR REPLACE INTO usage (provider, utilization, resets_at, paused_until, backoff_step, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    r.provider, r.utilization, r.resets_at, r.paused_until, r.backoff_step, db.now(),
  )
}

const changeListeners = new Set<() => void>()
export function onUsageChange(fn: () => void) {
  changeListeners.add(fn)
}
function changed() {
  emit({ type: 'usage' })
  for (const fn of changeListeners) fn()
}

export function report(p: ProviderName, s: UsageSample, tokens?: number) {
  if (tokens) db.run('INSERT INTO token_log (provider, at, tokens) VALUES (?, ?, ?)', p, Date.now(), tokens)
  if (s.utilization === undefined && s.resetsAt === undefined && !s.limited) return
  const r = row(p)
  if (s.utilization !== undefined) r.utilization = s.utilization
  if (s.resetsAt !== undefined) r.resets_at = s.resetsAt
  if (s.limited) r.paused_until = Math.max(r.paused_until ?? 0, s.resetsAt ?? 0) || r.paused_until
  save(r)
  changed()
}

/**
 * Block a provider until a time. Without a known time, wait with growing gaps (15 min, 30 min, 1 h…).
 * The gap grows once per limit episode (not once per run that hit it). A given reset time that turns out
 * to be too early also gets the growing gap, so a wrong time can't cause a resume storm.
 */
export function pause(p: ProviderName, until?: number): number {
  const r = row(p)
  const alreadyPaused = !!r.paused_until && r.paused_until > Date.now()
  const step = alreadyPaused ? Math.max(0, r.backoff_step - 1) : r.backoff_step
  if (!alreadyPaused) r.backoff_step++
  const gap = Date.now() + backoff(step, env.limitBackoffMs)
  const at = until && until > Date.now() ? (step > 0 ? Math.max(until, gap) : until) : gap
  r.paused_until = Math.max(r.paused_until && r.paused_until > Date.now() ? r.paused_until : 0, at)
  save(r)
  changed()
  return r.paused_until
}

/** A run finished without hitting the limit: the next unknown wait starts small again. */
export function succeeded(p: ProviderName) {
  const r = row(p)
  if (r.backoff_step === 0) return
  r.backoff_step = 0
  save(r)
}

export function pausedUntil(p: ProviderName): number | undefined {
  const r = row(p)
  return r.paused_until && r.paused_until > Date.now() ? r.paused_until : undefined
}

export function resetsAt(p: ProviderName): number | undefined {
  const r = row(p)
  return r.resets_at && r.resets_at > Date.now() ? r.resets_at : undefined
}

/** 0..100 usage of the current plan window, or undefined when unknown. */
export function utilization(p: ProviderName): { value: number; source: 'cli' | 'estimate' } | undefined {
  const r = row(p)
  if (r.utilization != null && r.resets_at && r.resets_at > Date.now()) return { value: r.utilization, source: 'cli' }
  if (r.utilization != null && r.resets_at && r.resets_at <= Date.now()) return { value: 0, source: 'cli' }
  if (env.windowTokens) {
    const t = db.get<{ n: number | null }>('SELECT SUM(tokens) AS n FROM token_log WHERE provider = ? AND at > ?', p, Date.now() - WINDOW_MS)
    return { value: Math.min(100, ((t?.n ?? 0) / env.windowTokens) * 100), source: 'estimate' }
  }
  return undefined
}
