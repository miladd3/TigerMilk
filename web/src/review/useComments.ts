// Change requests on a review ("Fix this"): on a line, on a change, or from an Ask thread. Open ones go to the
// agent with the next Request changes, and block Approve until then.
import { computed, ref } from 'vue'
import { deleteJson, getJson, postJson } from '@/shared/http'
import type { ReviewComment } from '@shared/types'

/** Where a new fix points: a line, a change (its first line and title), or what an Ask thread is about. */
export type FixTarget = { file: string; line?: number; symbol?: string; source: ReviewComment['source'] }

export function useComments(key: () => string | undefined) {
  const comments = ref<ReviewComment[]>([])
  const error = ref<string | null>(null)
  const saving = ref(false)
  const open = computed(() => comments.value.filter((c) => c.status === 'open'))

  async function load() {
    if (key()) comments.value = await getJson<ReviewComment[]>(`/reviews/${key()}/comments`).catch(() => comments.value)
  }
  async function add(target: FixTarget, text: string): Promise<boolean> {
    saving.value = true
    error.value = null
    try {
      const c = await postJson<ReviewComment>(`/reviews/${key()}/comments`, { ...target, text })
      comments.value = [...comments.value, c]
      return true
    } catch (e) {
      error.value = (e as Error).message
      return false
    } finally {
      saving.value = false
    }
  }
  async function remove(id: number) {
    error.value = null
    try {
      await deleteJson(`/reviews/${key()}/comments/${id}`)
      comments.value = comments.value.filter((c) => c.id !== id)
    } catch (e) {
      error.value = (e as Error).message
    }
  }
  /** Open fixes on lines of one file, for the code view. */
  const lineNotes = (file: string | undefined) =>
    open.value.filter((c) => c.file === file && c.line).map((c) => ({ line: c.line!, text: c.text }))

  return { comments, open, error, saving, load, add, remove, lineNotes }
}
