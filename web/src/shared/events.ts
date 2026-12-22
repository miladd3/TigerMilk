// Live updates from the server (Server-Sent Events). One shared connection for the whole app.
// Read with fetch, because EventSource can't send the sign-in header.
import { authHeaders, sessionEnded } from './session'
import type { ServerEvent } from '@shared/types'

type Listener = (e: ServerEvent) => void
const listeners = new Set<Listener>()
let running = false

async function read() {
  const res = await fetch('/api/events', { headers: authHeaders(), cache: 'no-store' })
  if (res.status === 401) {
    running = false
    return sessionEnded()
  }
  if (!res.ok || !res.body) return
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    buf += value
    const parts = buf.split('\n\n')
    buf = parts.pop()!
    for (const p of parts) {
      if (!p.startsWith('data: ')) continue
      const e = JSON.parse(p.slice(6)) as ServerEvent
      for (const l of listeners) {
        try {
          l(e)
        } catch (err) {
          console.error(err)
        }
      }
    }
  }
}

async function connect() {
  running = true
  while (running) {
    await read().catch(() => {})
    if (running) await new Promise((r) => setTimeout(r, 2000))
  }
}

export function onServerEvent(l: Listener): () => void {
  if (!running) void connect()
  listeners.add(l)
  return () => listeners.delete(l)
}
