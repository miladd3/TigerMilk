// Agent processes run in their own process group, so stopping one also stops whatever it left running
// (a background test run, a dev server, a wait loop): those would otherwise keep its output open.
import type { ChildProcess } from 'node:child_process'

const live = new Set<number>()

/** Stop a process group started with `detached: true`: politely, then for good after 3 s. */
export function killGroup(p: ChildProcess) {
  const pid = p.pid
  if (!pid || !live.has(pid)) return
  try {
    process.kill(-pid, 'SIGTERM')
  } catch { /* gone */ }
  setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ }
    live.delete(pid)
  }, 3000).unref()
}

export function track(p: ChildProcess) {
  if (p.pid) live.add(p.pid)
}

// Don't leave agents behind when Tigermilk stops (runs resume after a restart).
process.once('exit', () => {
  for (const pid of live) {
    try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ }
  }
})
