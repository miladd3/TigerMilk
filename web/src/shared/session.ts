// This browser's sign-in. A token in localStorage, not a cookie: cookies are shared by every port of a
// host name, so previews of agent-written code would receive them.
const KEY = 'tigermilk.session'
/** From before the app was called Tigermilk, so nobody has to sign in again. */
const OLD_KEY = 'factory.session'

export function authHeaders(): Record<string, string> {
  const token = localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY)
  return token ? { authorization: `Bearer ${token}` } : {}
}
export const saveSession = (token: string) => localStorage.setItem(KEY, token)
export function clearSession() {
  localStorage.removeItem(KEY)
  localStorage.removeItem(OLD_KEY)
}

let onEnd = () => {}
/** Called when the server no longer accepts this browser's session. */
export function onSessionEnd(fn: () => void) {
  onEnd = fn
}
export function sessionEnded() {
  clearSession()
  onEnd()
}
