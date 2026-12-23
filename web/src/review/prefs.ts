// Small view settings kept in this browser. Storage can be blocked, so failures are ignored.
const name = (key: string) => `tigermilk:${key}`

export function loadFlag(key: string): boolean {
  try { return localStorage.getItem(name(key)) === '1' } catch { return false }
}

export function saveFlag(key: string, on: boolean) {
  try { localStorage.setItem(name(key), on ? '1' : '0') } catch { /* not kept */ }
}
