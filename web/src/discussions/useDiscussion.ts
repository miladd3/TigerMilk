// One discussion: its messages, the reply being written, and what it can be turned into (SPEC §6.5).
import { onUnmounted, ref, watch } from 'vue'
import { deleteJson, getJson, patchJson, postJson } from '@/shared/http'
import { useBusy } from '@/shared/useBusy'
import { useServerEvents } from '@/shared/useServerEvents'
import type { DiscussionDetail, HandoffDraft, Task } from '@shared/types'

/** An id of 0 means there is no discussion yet (the chat about a spec starts with the first question). */
export function useDiscussion(id: () => number) {
  const discussion = ref<DiscussionDetail | null>(null)
  const loadError = ref<string | null>(null)
  const { busy, error, run } = useBusy()

  let seq = 0
  let pending: ReturnType<typeof setTimeout> | undefined
  async function load() {
    const mine = ++seq
    if (!id()) return
    try {
      const d = await getJson<DiscussionDetail>(`/discussions/${id()}`)
      if (mine !== seq) return
      // Live text may have come in while this answer was on its way.
      const now = discussion.value?.live
      if (now && discussion.value!.id === d.id && now.block === d.live.block && now.text.length > d.live.text.length) d.live = now
      discussion.value = d
      loadError.value = null
    } catch (e) {
      if (mine === seq) loadError.value = (e as Error).message
    }
  }
  const soon = () => {
    clearTimeout(pending)
    pending = setTimeout(load, 100)
  }

  watch(id, () => {
    discussion.value = null
    void load()
  }, { immediate: true })
  onUnmounted(() => {
    seq++
    clearTimeout(pending)
  })

  useServerEvents((e) => {
    if (e.type === 'discussion' && e.discussionId === id()) return soon()
    if (e.type === 'task' && discussion.value?.tasks.some((t) => t.id === e.taskId)) return soon()
    if (e.type !== 'discussion_live' || e.discussionId !== id() || !discussion.value) return
    const live = discussion.value.live
    if (e.block === live.block && e.at <= live.text.length) live.text = live.text.slice(0, e.at) + e.text
    else if (e.block > live.block && e.at === 0) discussion.value.live = { block: e.block, text: e.text }
    else soon()
  })

  const base = () => `/discussions/${id()}`
  const act = (fn: () => Promise<unknown>) => run(async () => {
    await fn()
    await load()
  })
  return {
    discussion, loadError, busy, error,
    /** True once the server has it. */
    async send(text: string, images: string[]) {
      await act(() => postJson(`${base()}/messages`, { text, images }))
      return !error.value
    },
    /** From the next answer on; '' = the default. */
    setModel(model: string, effort: string) {
      // At once, so an effort picked right after the model doesn't send the old model back.
      if (discussion.value) Object.assign(discussion.value, { model, effort })
      return act(() => patchJson(base(), { model, effort }))
    },
    stop: () => act(() => postJson(`${base()}/stop`)),
    resume: () => act(() => postJson(`${base()}/continue`)),
    recheck: () => act(() => postJson(`${base()}/checks`)),
    merge: () => act(() => postJson(`${base()}/merge`)),
    async openPull(d?: HandoffDraft) {
      await act(() => postJson(`${base()}/pr`, d ?? {}))
      return !error.value
    },
    async makeTask(d: HandoffDraft): Promise<Task | undefined> {
      let task: Task | undefined
      await act(async () => { task = await postJson<Task>(`${base()}/task`, d) })
      return task
    },
    draft: (kind: 'pr' | 'task') => postJson<HandoffDraft>(`${base()}/draft`, { kind }),
    async remove() {
      await run(() => deleteJson(base()))
      return !error.value
    },
  }
}
