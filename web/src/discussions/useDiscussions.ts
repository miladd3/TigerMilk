import { ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import { useServerEvents } from '@/shared/useServerEvents'
import type { Discussion, ProviderName } from '@shared/types'

/** Every discussion, newest activity first, kept fresh by server events. */
export function useDiscussions() {
  const discussions = ref<Discussion[]>([])
  const error = ref<string | null>(null)
  const loaded = ref(false)
  let pending: ReturnType<typeof setTimeout> | undefined

  async function load() {
    try {
      discussions.value = await getJson<Discussion[]>('/discussions')
      error.value = null
      loaded.value = true
    } catch (e) {
      error.value = (e as Error).message
    }
  }
  void load()
  useServerEvents((e) => {
    if (e.type !== 'discussion') return
    clearTimeout(pending)
    pending = setTimeout(load, 200)
  })

  const create = (input: { repoId: number; text: string; agent: ProviderName; model: string; effort: string; images: string[] }) => postJson<Discussion>('/discussions', input)
  return { discussions, error, loaded, create }
}
