import { computed, ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import type { AskTarget, AskThread } from '@shared/types'

/** A question sent for one subject: waiting for its answer, or failed with `error`. */
type Pending = { question: string; error: string | null }

/** A change is the same by its blocks, whatever its title says. */
export const targetKey = (t: AskTarget) => `${t.file}|${t.blocks ? `#${t.blocks.join()}` : t.symbol}`

export function useAsk(key: () => string | undefined) {
  const threads = ref<AskThread[]>([])
  const active = ref<AskTarget | null>(null)
  /** Pending questions per subject, so opening another one doesn't show this one's question. */
  const pending = ref(new Map<string, Pending>())
  /** Bumped on every "ask about X" click, so the panel focuses its input even if X is already open. */
  const focusRequest = ref(0)

  const thread = computed(() =>
    active.value ? threads.value.find((t) => targetKey(t) === targetKey(active.value!)) : undefined)
  const activePending = computed(() => (active.value ? pending.value.get(targetKey(active.value)) : undefined))
  /** The active subject's question is waiting for an answer. */
  const sending = computed(() => !!activePending.value && !activePending.value.error)
  const pendingQuestion = computed(() => activePending.value?.question ?? null)
  const sendError = computed(() => activePending.value?.error ?? null)

  async function load() {
    if (key()) threads.value = await getJson<AskThread[]>(`/reviews/${key()}/threads`)
  }

  function focus({ file, symbol, blocks }: AskTarget) {
    active.value = { file, symbol, blocks }
    focusRequest.value++
  }

  async function send(question: string) {
    const target = active.value
    if (!target || sending.value) return
    const k = targetKey(target)
    const threadId = thread.value?.id
    pending.value.set(k, { question, error: null })
    try {
      const t = await postJson<AskThread>(`/reviews/${key()}/ask`, {
        threadId, ...target, question,
      })
      threads.value = [t, ...threads.value.filter((x) => x.id !== t.id)]
      pending.value.delete(k)
    } catch (e) {
      pending.value.set(k, { question, error: (e as Error).message })
    }
  }

  return { threads, active, thread, sending, pendingQuestion, sendError, focusRequest, load, focus, send }
}
