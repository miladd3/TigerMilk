import { onUnmounted, ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import { useServerEvents } from '@/shared/useServerEvents'
import type { Task } from '@shared/types'

/** The tasks of every repo, kept fresh by server events. */
export function useTasks() {
  const tasks = ref<Task[]>([])
  const error = ref<string | null>(null)
  let pending: ReturnType<typeof setTimeout> | undefined

  async function load() {
    try {
      tasks.value = await getJson<Task[]>('/tasks')
      error.value = null
    } catch (e) {
      error.value = (e as Error).message
    }
  }
  void load()
  useServerEvents((e) => {
    if (e.type !== 'task' && e.type !== 'run') return
    clearTimeout(pending)
    pending = setTimeout(load, 150)
  })
  // "Paused until" times pass without an event; re-read now and then.
  const tick = setInterval(load, 60_000)
  onUnmounted(() => clearInterval(tick))

  async function create(input: { repoId: number; title: string; body: string; start: boolean }) {
    const t = await postJson<Task>('/tasks', input)
    await load()
    return t
  }

  return { tasks, error, create }
}
