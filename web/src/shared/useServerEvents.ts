import { onUnmounted } from 'vue'
import { onServerEvent } from './events'
import type { ServerEvent } from '@shared/types'

/** Listen to server events while the component is mounted. */
export function useServerEvents(fn: (e: ServerEvent) => void) {
  const off = onServerEvent(fn)
  onUnmounted(off)
}
