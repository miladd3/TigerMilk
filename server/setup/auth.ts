// Who may use this Tigermilk. One password (SPEC §3): TIGERMILK_PASSWORD, or one chosen on the welcome page.
// With TIGERMILK_SETUP=1 (the Docker image) a fresh server stays locked until someone enters the one-time
// setup code, which only a person with access to the machine can read.
//
// Sessions are bearer tokens, not cookies: cookies are shared by every port of a host name, so a preview
// (agent-written code on another port) would receive them.
import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IncomingMessage } from 'node:http'
import * as db from '../shared/db.ts'
import { env } from '../shared/env.ts'
import { HttpError } from '../repos/repos.ts'
import type { AuthState } from '../../shared/types.ts'

const CODE_FILE = join(env.dataDir, 'setup-code')
/** No 0/O or 1/I/L: the code is read off a terminal and typed on a phone. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const SESSION_DAYS = 90

const sha = (s: string) => createHash('sha256').update(s).digest()
const same = (a: string, b: string) => timingSafeEqual(sha(a), sha(b))

/** "salt:hash" of the password chosen on the welcome page. */
const stored = () => db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'password'")?.value
const scrypt = (password: string, salt: string) => scryptSync(password, salt, 32).toString('hex')

export const required = () => !!(env.password || stored() || env.setup)
const needsSetup = () => env.setup && !env.password && !stored()

/** On startup: make (or keep) the setup code while nobody has claimed this server. */
export function prepare() {
  if (!needsSetup()) return rmSync(CODE_FILE, { force: true })
  if (!existsSync(CODE_FILE)) {
    const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
    writeFileSync(CODE_FILE, `${code.slice(0, 4)}-${code.slice(4)}\n`, { mode: 0o600 })
  }
  console.log(`[tigermilk] setup code: ${readFileSync(CODE_FILE, 'utf8').trim()}`)
}

/** Sessions are stored keyed by the current password, so changing it signs every device out. */
const sessionId = (token: string) => createHmac('sha256', env.password ?? stored() ?? '').update(token).digest('hex')

function newSession(): { token: string } {
  const token = randomBytes(32).toString('hex')
  db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now())
  db.run('INSERT INTO sessions (id, expires_at) VALUES (?, ?)', sessionId(token), Date.now() + SESSION_DAYS * 86_400_000)
  return { token }
}

const credentials = (req: IncomingMessage) => (req.headers.authorization ?? '').split(' ')

export function authorized(req: IncomingMessage): boolean {
  if (!required()) return true
  const [scheme, value] = credentials(req)
  if (!value || needsSetup()) return false
  if (scheme === 'Bearer') return !!db.get('SELECT id FROM sessions WHERE id = ? AND expires_at > ?', sessionId(value), Date.now())
  // Scripts may keep using basic auth with TIGERMILK_PASSWORD (any user name).
  if (scheme === 'Basic' && env.password) return same(Buffer.from(value, 'base64').toString().split(':').slice(1).join(':'), env.password)
  return false
}

export function state(req: IncomingMessage): AuthState {
  if (needsSetup()) return { state: 'setup', password: true }
  return { state: authorized(req) ? 'ok' : 'login', password: required() }
}

// Guessing: ten wrong tries a minute, for everyone together.
let wrong: number[] = []
function guard<T>(check: () => T | null, message: string): T {
  wrong = wrong.filter((at) => at > Date.now() - 60_000)
  if (wrong.length >= 10) throw new HttpError(429, 'Too many wrong tries. Wait a minute.')
  const r = check()
  if (r) return r
  wrong.push(Date.now())
  // Not 401: the UI treats that as "your session ended".
  throw new HttpError(403, message)
}

const plain = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

export function setup(body: { code?: unknown; password?: unknown }) {
  if (!needsSetup()) throw new HttpError(409, 'This Tigermilk is already set up.')
  if (typeof body.password !== 'string' || body.password.length < 8) throw new HttpError(400, 'Use at least 8 characters for the password.')
  guard(() => same(plain(body.code), plain(readFileSync(CODE_FILE, 'utf8'))), 'That setup code is not right.')
  const salt = randomBytes(16).toString('hex')
  db.run("INSERT INTO settings (key, value) VALUES ('password', ?)", `${salt}:${scrypt(body.password, salt)}`)
  rmSync(CODE_FILE, { force: true })
  return newSession()
}

export function login(body: { password?: unknown }) {
  if (needsSetup()) throw new HttpError(409, 'This Tigermilk is not set up yet.')
  const given = String(body.password ?? '')
  guard(() => {
    if (env.password) return same(given, env.password)
    const [salt, hash] = (stored() ?? '').split(':')
    return !!hash && same(scrypt(given, salt), hash)
  }, 'Wrong password.')
  return newSession()
}

export function logout(req: IncomingMessage) {
  const [scheme, value] = credentials(req)
  if (scheme === 'Bearer' && value) db.run('DELETE FROM sessions WHERE id = ?', sessionId(value))
  return { ok: true }
}

/** Forgot the password: back to the setup code on the next start (server/reset-password.ts). */
export function reset() {
  db.run("DELETE FROM settings WHERE key = 'password'")
  db.run('DELETE FROM sessions')
}
