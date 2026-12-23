// The model picked last, in any discussion: a new one starts with it. Kept in this browser.
import type { ProviderName } from '@shared/types'

export interface Pick { agent: ProviderName; model: string; effort: string }

const KEY = 'tigermilk.pick'

export function lastPick(): Pick | undefined {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? undefined } catch { return undefined }
}
export function keepPick(pick: Pick) {
  try { localStorage.setItem(KEY, JSON.stringify(pick)) } catch { /* private mode */ }
}
