import { reactive } from 'vue'
import { postJson } from '@/shared/http'
import type { ChangedFile } from '@shared/types'

/** 'why': why the file is part of the change. 'notes': its edits, or a new file's key behaviors. */
export type ExplainKind = 'why' | 'notes'

/** Explanations asked for by hand, when the review doesn't have them. */
export function useExplain(key: () => string | undefined, onLearned: (path: string, patch: Partial<ChangedFile>) => void) {
  /** What's running or failed, by `kind|path`, so switching files doesn't mix them up. */
  const busy = reactive(new Set<string>())
  const errors = reactive(new Map<string, string>())
  const id = (kind: ExplainKind, path: string) => `${kind}|${path}`

  async function explain(kind: ExplainKind, path: string) {
    const k = id(kind, path)
    if (busy.has(k)) return
    busy.add(k)
    errors.delete(k)
    try {
      onLearned(path, await postJson<Partial<ChangedFile>>(`/reviews/${key()}/${kind}`, { path }))
    } catch (e) {
      errors.set(k, (e as Error).message)
    } finally {
      busy.delete(k)
    }
  }

  return {
    explain,
    isBusy: (kind: ExplainKind, path: string) => busy.has(id(kind, path)),
    errorOf: (kind: ExplainKind, path: string) => errors.get(id(kind, path)) ?? null,
  }
}
