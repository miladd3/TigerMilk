// The running app for a task: its branch (and the base branch, to compare), started by tigermilk.yaml preview.command.
import { computed, ref, watch } from 'vue'
import { deleteJson, getJson, postJson } from '@/shared/http'
import { useServerEvents } from '@/shared/useServerEvents'
import type { PreviewState, PreviewTarget } from '@shared/types'

export function previewUrl(s: PreviewState): string | null {
  if (s.status !== 'running' || !s.port) return null
  return `${location.protocol}//${location.hostname}:${s.port}${s.path}`
}

export function usePreview(taskId: () => number) {
  const states = ref<PreviewState[]>([])
  const error = ref<string | null>(null)
  const busy = ref<PreviewTarget | null>(null)
  const byTarget = (t: PreviewTarget) => computed(() => states.value.find((s) => s.target === t) ?? null)

  async function load() {
    try {
      states.value = await getJson<PreviewState[]>(`/tasks/${taskId()}/preview`)
    } catch (e) {
      error.value = (e as Error).message
    }
  }
  async function start(target: PreviewTarget) {
    busy.value = target
    error.value = null
    try {
      states.value = await postJson<PreviewState[]>(`/tasks/${taskId()}/preview`, { target })
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      busy.value = null
    }
  }
  async function stop(target: PreviewTarget) {
    busy.value = target
    try {
      states.value = await deleteJson<PreviewState[]>(`/tasks/${taskId()}/preview?target=${target}`)
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      busy.value = null
    }
  }

  useServerEvents((e) => {
    if (e.type === 'preview' && e.taskId === taskId()) void load()
  })
  watch(taskId, () => { states.value = []; error.value = null; void load() }, { immediate: true })

  return { states, error, busy, task: byTarget('task'), base: byTarget('base'), load, start, stop }
}
