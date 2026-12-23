import { computed, ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import type { Repo } from '@shared/types'

const repos = ref<Repo[]>([])
const STORAGE_KEY = 'tigermilk.repo'
const currentId = ref<number | null>(Number(localStorage.getItem(STORAGE_KEY)) || null)

/** Registered repos and the chosen one (remembered in this browser). */
export function useRepos() {
  const current = computed(() => repos.value.find((r) => r.id === currentId.value) ?? repos.value[0] ?? null)
  async function load() {
    repos.value = await getJson<Repo[]>('/repos')
  }
  function select(id: number) {
    currentId.value = id
    try { localStorage.setItem(STORAGE_KEY, String(id)) } catch { /* private mode */ }
  }
  async function add(path: string) {
    const r = await postJson<Repo>('/repos', { path })
    await load()
    select(r.id)
    return r
  }
  return { repos, current, load, select, add }
}
