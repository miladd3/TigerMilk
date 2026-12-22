// This browser's sign-in. A token in localStorage, not a cookie: cookies are shared by every port of a
// host name, so previews of agent-written code would receive them.
const KEY = 'factory.session'

export function authHeaders(): Record<string, string> {
  const token = localStorage.getItem(KEY)
  return token ? { authorization: `Bearer ${token}` } : {}
}
export const saveSession = (token: string) => localStorage.setItem(KEY, token)
export const clearSession = () => localStorage.removeItem(KEY)

let onEnd = () => {}
/** Called when the server no longer accepts this browser's session. */
export function onSessionEnd(fn: () => void) {
  onEnd = fn
}
export function sessionEnded() {
  clearSession()
  onEnd()
}
