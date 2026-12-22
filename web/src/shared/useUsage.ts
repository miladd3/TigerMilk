import { ref } from 'vue'
import { getJson } from './http'
import { useServerEvents } from './useServerEvents'
import type { UsageReport } from '@shared/types'

/** Plan usage per provider, refreshed on server events. */
export function useUsage() {
  const usage = ref<UsageReport | null>(null)
  let pending: ReturnType<typeof setTimeout> | undefined
  const load = async () => {
    usage.value = await getJson<UsageReport>('/usage').catch(() => usage.value)
  }
  useServerEvents((e) => {
    if (e.type !== 'usage') return
    clearTimeout(pending)
    pending = setTimeout(load, 300)
  })
  load()
  return { usage, load }
}
