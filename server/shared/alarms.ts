// Do something at a time that can be days away (a plan limit that resets). One alarm per id; a restart forgets them.

export function alarms() {
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  function set(id: number, at: number, fn: () => void) {
    clearTimeout(timers.get(id))
    // setTimeout can't wait longer than ~24.8 days; re-arm in steps.
    const wait = Math.min(Math.max(0, at - Date.now()), 2 ** 31 - 1)
    timers.set(id, setTimeout(() => {
      if (Date.now() < at) return set(id, at, fn)
      timers.delete(id)
      fn()
    }, wait))
  }
  function clear(id: number) {
    clearTimeout(timers.get(id))
    timers.delete(id)
  }
  return { set, clear }
}
