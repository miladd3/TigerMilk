// Run shell commands and keep their output: verify commands and the repo's own steps.
import { spawn } from 'node:child_process'
import { env } from './env.ts'
import { safeEnv } from './childenv.ts'
import type { VerifyResult } from '../../shared/types.ts'

/**
 * The command runs agent-written code, so it gets no TigerMilk secrets, and it runs in its own
 * process group: a timeout or a cancel kills everything it started (test runners, servers), not just `sh`.
 */
function sh(cmd: string, cwd: string, signal: AbortSignal, timeout: number): Promise<VerifyResult> {
  return new Promise((resolve) => {
    const p = spawn('sh', ['-c', cmd], { cwd, detached: true, env: safeEnv({ CI: '1' }) })
    let out = ''
    let timedOut = false
    const add = (c: Buffer) => (out = (out + c).slice(-20_000))
    p.stdout.on('data', add)
    p.stderr.on('data', add)
    const killGroup = () => {
      try {
        process.kill(-p.pid!, 'SIGKILL')
      } catch { /* already gone */ }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killGroup()
    }, timeout)
    signal.addEventListener('abort', killGroup, { once: true })
    p.on('error', (e) => { out += `\n${e.message}` })
    p.on('exit', () => {
      // Grandchildren may still hold the pipes open; the group is done once sh exits or was killed.
      setTimeout(() => {
        p.stdout.destroy()
        p.stderr.destroy()
      }, 2000).unref()
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', killGroup)
      if (timedOut) out += `\n(timed out after ${Math.round(timeout / 1000)} s)`
      resolve({ command: cmd, ok: code === 0 && !timedOut, exitCode: code ?? -1, output: out.slice(-6000) })
    })
  })
}

/** Run commands one after another until one fails. After a cancel, the caller looks at `signal`. */
export async function runCommands(
  commands: string[], cwd: string, signal: AbortSignal, timeout = env.verifyTimeoutMs,
  log: (kind: 'tool' | 'text' | 'error', text: string) => void = () => {},
): Promise<VerifyResult[]> {
  const results: VerifyResult[] = []
  for (const c of commands) {
    log('tool', `$ ${c}`)
    const res = await sh(c, cwd, signal, timeout)
    if (signal.aborted) break
    log(res.ok ? 'text' : 'error', `${res.ok ? 'passed' : `failed (exit ${res.exitCode})`}: ${c}`)
    results.push(res)
    if (!res.ok) break
  }
  return results
}
