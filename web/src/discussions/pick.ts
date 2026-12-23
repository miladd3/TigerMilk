// The model picked last, in any discussion: a new one starts with it. Kept in this browser.
import type { ProviderName } from '@shared/types'

export interface Pick { agent: ProviderName; model: string; effort: string }

const KEY = 'factory.pick'

export function lastPick(): Pick {
  const none: Pick = { agent: 'claude', model: '', effort: '' }
  try { return { ...none, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return none }
}
export function keepPick(pick: Pick) {
  try { localStorage.setItem(KEY, JSON.stringify(pick)) } catch { /* private mode */ }
}
