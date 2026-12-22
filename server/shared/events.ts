// In-process event bus. The UI listens over Server-Sent Events; pause/resume also go to an optional webhook.
import { env } from './env.ts'
import type { ServerEvent } from '../../shared/types.ts'

type Listener = (e: ServerEvent) => void
const listeners = new Set<Listener>()

export function emit(e: ServerEvent) {
  for (const l of listeners) l(e)
}

export function subscribe(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** A notification the human should see even when the page is closed (SPEC §8.2 step 5). */
export function notify(title: string, body: string, taskId?: number) {
  emit({ type: 'notify', title, body, taskId })
  console.log(`[notify] ${title}: ${body}`)
  if (env.notifyUrl) {
    fetch(env.notifyUrl, { method: 'POST', headers: { Title: title }, body }).catch((e) =>
      console.warn('[notify] webhook failed:', (e as Error).message))
  }
}
