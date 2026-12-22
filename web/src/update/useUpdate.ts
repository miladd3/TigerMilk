import { ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import type { UpdateState } from '@shared/types'

const update = ref<UpdateState | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined

function set(next: UpdateState) {
  // The new version answers: load its pages too.
  if (update.value?.updating && next.version !== update.value.version) return location.reload()
  update.value = next
}

async function load() {
  // While Factory restarts nothing answers: keep what we know and ask again.
  await getJson<UpdateState>('/update').then(set, () => {})
  again()
}

function again() {
  clearTimeout(timer)
  timer = setTimeout(load, update.value?.updating ? 2000 : 15 * 60_000)
}

/** Whether there is a new version of Factory, and installing it. One state for all pages. */
export function useUpdate() {
  async function start() {
    set(await postJson<UpdateState>('/update'))
    again()
  }
  return { update, load, start }
}
