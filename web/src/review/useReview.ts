import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { getJson, patchJson, postJson, query } from '@/shared/http'
import type { ChangedFile, Decision, FileClass, FileView, Review } from '@shared/types'

export type ReviewSource = { key: string } | { repo: string; pr: number } | { repo: string; base: string; head: string }

export function useReview() {
  const review = ref<Review | null>(null)
  const error = ref<string | null>(null)
  const loading = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  const important = computed(() => review.value?.files.filter((f) => f.class === 'important') ?? [])
  const boring = computed(() => review.value?.files.filter((f) => f.class === 'boring') ?? [])
  /** Files the gate (gates.code_review) requires before Approve. */
  const required = computed<ChangedFile[]>(() => {
    const r = review.value
    if (!r || r.gate === 'off') return []
    return r.gate === 'all' ? r.files : important.value
  })
  const reviewedCount = computed(() => required.value.filter((f) => f.reviewed).length)
  /** The AI is still deciding which files are important. */
  const checking = computed(() => review.value?.aiStatus === 'pending')
  /** The AI may still raise boring files to important (SPEC §7); the server refuses Approve until it's done. */
  const waitingForAi = computed(() => review.value?.gate === 'important_only' && checking.value)
  const canApprove = computed(() => !waitingForAi.value && required.value.length === reviewedCount.value)

  function poll() {
    clearTimeout(timer)
    const r = review.value
    if (!r || ![r.aiStatus, r.notesStatus, r.askStatus, r.scopeStatus].includes('pending')) return
    timer = setTimeout(async () => {
      review.value = await getJson<Review>(`/reviews/${r.key}`).catch(() => review.value)
      poll()
    }, 2000)
  }
  onUnmounted(() => clearTimeout(timer))

  async function open(src: ReviewSource) {
    loading.value = true
    error.value = null
    try {
      if ('key' in src) review.value = await getJson<Review>(`/reviews/${src.key}`)
      else if ('pr' in src) review.value = await postJson<Review>('/reviews/pull', { repo: src.repo, number: src.pr })
      else review.value = await postJson<Review>('/reviews', src)
      poll()
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      loading.value = false
    }
  }

  async function update(patch: { path: string; override?: FileClass | null; reviewed?: boolean }) {
    review.value = await patchJson<Review>(`/reviews/${review.value!.key}/files`, patch)
  }

  async function decide(decision: Decision, comment?: string) {
    review.value = await postJson<Review>(`/reviews/${review.value!.key}/decision`, { decision, comment })
  }

  async function retryAi() {
    review.value = await postJson<Review>(`/reviews/${review.value!.key}/retry`)
    poll()
  }

  /** An explanation asked for by hand arrived: show it without a reload. */
  function learn(path: string, patch: Partial<ChangedFile>) {
    const f = review.value?.files.find((x) => x.path === path)
    if (f) Object.assign(f, patch)
  }

  return { review, error, loading, important, boring, required, reviewedCount, canApprove, checking, waitingForAi, open, update, decide, retryAi, learn }
}

export function useFileView(key: () => string | undefined) {
  const cache = new Map<string, FileView>()
  const view = shallowRef<FileView | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** Bumped per load, so a slow answer for an earlier file can't replace the latest one. */
  let latest = 0

  async function load(path: string) {
    const k = key()
    if (!k) return
    const token = ++latest
    error.value = null
    if (cache.has(path)) {
      loading.value = false
      view.value = cache.get(path)!
      return
    }
    loading.value = true
    try {
      const v = await getJson<FileView>(`/reviews/${k}/file?${query({ path })}`)
      cache.set(path, v)
      if (token === latest) view.value = v
    } catch (e) {
      if (token === latest) error.value = (e as Error).message
    } finally {
      if (token === latest) loading.value = false
    }
  }
  return { view, loading, error, load }
}
