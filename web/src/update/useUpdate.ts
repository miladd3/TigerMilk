import { ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import type { UpdateState } from '@shared/types'

const update = ref<UpdateState | null>(null)
/** The version this page was loaded from. */
let loaded: string | null | undefined
let timer: ReturnType<typeof setTimeout> | undefined

/** Text the human typed and did not send yet: a reload would lose it. */
const typing = () => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input:not([type=checkbox], [type=radio])')]
  .some((field) => field.value !== field.defaultValue)

function set(next: UpdateState) {
  loaded ??= next.version
  // Another version answers now: load its pages too. An installed app has no refresh button.
  if (next.version !== loaded && !typing()) return location.reload()
  update.value = next
}

async function load() {
  // While Tigermilk restarts, or a phone wakes up, nothing answers: keep what we know and ask again soon.
  const ok = await getJson<UpdateState>('/update').then((next) => (set(next), true), () => false)
  again(!ok || update.value?.updating ? 2000 : 60_000)
}

function again(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(load, ms)
}

// Timers stand still while an app is in the background, so look again when it comes back.
document.addEventListener('visibilitychange', () => {
  if (timer && document.visibilityState === 'visible') void load()
})

/** Whether there is a new version of Tigermilk, and installing it. One state for all pages. */
export function useUpdate() {
  async function start() {
    set(await postJson<UpdateState>('/update'))
    again(2000)
  }
  return { update, load, start }
}
