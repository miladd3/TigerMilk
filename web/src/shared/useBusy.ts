import { ref } from 'vue'

/** Run one action at a time, keeping its error message for the page. */
export function useBusy() {
  const busy = ref(false)
  const error = ref<string | null>(null)
  async function run(fn: () => Promise<unknown>) {
    if (busy.value) return
    busy.value = true
    error.value = null
    try {
      await fn()
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      busy.value = false
    }
  }
  return { busy, error, run }
}
