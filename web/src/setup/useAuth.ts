import { ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import { clearSession, saveSession } from '@/shared/session'
import type { AuthState } from '@shared/types'

const auth = ref<AuthState | null>(null)

/** Whether this browser is signed in, and signing in. */
export function useAuth() {
  async function load() {
    auth.value = await getJson<AuthState>('/auth')
    return auth.value
  }
  function forget() {
    auth.value = null
  }
  async function enter(path: string, body: unknown) {
    saveSession((await postJson<{ token: string }>(path, body)).token)
    await load()
  }
  const login = (password: string) => enter('/auth/login', { password })
  const setup = (code: string, password: string) => enter('/auth/setup', { code, password })
  async function logout() {
    await postJson('/auth/logout').catch(() => {})
    clearSession()
    // A full load, so nothing of the old session stays in memory.
    location.assign('/login')
  }
  return { auth, load, forget, login, setup, logout }
}
