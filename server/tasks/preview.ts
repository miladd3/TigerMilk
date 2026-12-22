// Preview: run the app from a task's worktree so the human can try the change before reading code.
// The command comes from factory.yaml (preview.command) and runs agent-written code, so like verify
// commands it gets no Factory secrets and runs in its own process group. One process per task and target:
// 'task' runs the task's worktree, 'base' runs a detached checkout of the base branch to compare with.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import * as git from '../shared/git.ts'
import * as repos from '../repos/repos.ts'
import { env } from '../shared/env.ts'
import { emit } from '../shared/events.ts'
import { safeEnv } from '../shared/childenv.ts'
import { HttpError } from '../repos/repos.ts'
import type { PreviewState, PreviewTarget } from '../../shared/types.ts'

interface Running {
  state: PreviewState
  proc?: ChildProcess
  /** Detached checkout made for a base preview; removed on stop. */
  baseDir?: string
  repoPath: string
  stopping: boolean
}

const running = new Map<string, Running>()
const id = (taskId: number, target: PreviewTarget) => `${taskId}:${target}`
/** How long a command may take to open its port. */
const START_TIMEOUT_MS = Number(process.env.FACTORY_PREVIEW_TIMEOUT_MS ?? 120_000)

export function list(taskId: number): PreviewState[] {
  return (['task', 'base'] as const).map((t) => running.get(id(taskId, t))?.state ?? { target: t, status: 'stopped', path: '/', output: '' })
}

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.unref()
    s.on('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => ok(port))
    })
  })
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((ok) => {
    const c = connect({ port, host: '127.0.0.1' })
    c.once('connect', () => { c.destroy(); ok(true) })
    c.once('error', () => ok(false))
    c.setTimeout(1000, () => { c.destroy(); ok(false) })
  })
}

function killGroup(p?: ChildProcess) {
  if (!p?.pid || p.exitCode !== null) return
  try {
    process.kill(-p.pid, 'SIGTERM')
  } catch { /* gone */ }
  const pid = p.pid
  setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL') } catch { /* gone */ }
  }, 3000).unref()
}

export interface PreviewTask {
  id: number
  repoId: number
  base: string
  worktree?: string
}

export async function start(task: PreviewTask, target: PreviewTarget): Promise<PreviewState> {
  if (target !== 'task' && target !== 'base') throw new HttpError(400, 'target must be task or base')
  const repo = repos.byId(task.repoId)
  const cfg = await repos.config(repo.path)
  const command = cfg.preview.command
  if (!command) throw new HttpError(400, 'no preview command: add preview.command to factory.yaml (Settings)')
  if (target === 'task' && (!task.worktree || !existsSync(task.worktree))) throw new HttpError(409, 'nothing to preview yet: the agent has not started on the code')
  await stop(task.id, target)

  let cwd = task.worktree!
  let baseDir: string | undefined
  let sha: string | undefined
  if (target === 'base') {
    sha = await git.resolveSha(repo.path, task.base)
    baseDir = resolve(env.worktreeDir, `preview-base-${task.id}`)
    mkdirSync(env.worktreeDir, { recursive: true })
    if (existsSync(baseDir)) await git.removeWorktree(repo.path, baseDir)
    await git.addDetachedWorktree(repo.path, baseDir, sha)
    cwd = baseDir
  }

  const port = await freePort()
  const r: Running = { state: { target, status: 'starting', port, path: cfg.preview.path, sha, output: '' }, baseDir, repoPath: repo.path, stopping: false }
  running.set(id(task.id, target), r)
  const changed = () => emit({ type: 'preview', taskId: task.id })

  const proc = spawn('sh', ['-c', command], { cwd, detached: true, env: safeEnv({ PORT: String(port), BROWSER: 'none' }) })
  r.proc = proc
  const add = (c: Buffer) => (r.state.output = (r.state.output + c).slice(-6000))
  proc.stdout.on('data', add)
  proc.stderr.on('data', add)
  proc.on('error', (e) => add(Buffer.from(`\n${e.message}\n`)))
  proc.on('exit', (code) => {
    if (running.get(id(task.id, target)) !== r) return
    if (!r.stopping) Object.assign(r.state, { status: 'failed', error: `the preview command exited (${code ?? 'killed'})` })
    changed()
  })
  changed()

  // Ready once something listens on the port.
  void (async () => {
    const end = Date.now() + START_TIMEOUT_MS
    while (Date.now() < end && r.state.status === 'starting') {
      if (await portOpen(port)) {
        if (r.state.status === 'starting') {
          r.state.status = 'running'
          changed()
        }
        return
      }
      await new Promise((ok) => setTimeout(ok, 400))
    }
    if (r.state.status === 'starting') {
      Object.assign(r.state, { status: 'failed', error: `nothing listened on port ${port} within ${Math.round(START_TIMEOUT_MS / 1000)} s. Does the command use $PORT?` })
      r.stopping = true
      killGroup(proc)
      changed()
    }
  })()
  return r.state
}

export async function stop(taskId: number, target: PreviewTarget) {
  const r = running.get(id(taskId, target))
  if (!r) return
  r.stopping = true
  running.delete(id(taskId, target))
  killGroup(r.proc)
  if (r.baseDir) await git.removeWorktree(r.repoPath, r.baseDir)
  emit({ type: 'preview', taskId })
}

/** The task is done or deleted: its previews go too. */
export async function stopTask(taskId: number) {
  await Promise.all([stop(taskId, 'task'), stop(taskId, 'base')])
}

// Don't leave dev servers behind when Factory stops.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    for (const r of running.values()) killGroup(r.proc)
    process.exit(0)
  })
}
process.once('exit', () => {
  for (const r of running.values()) {
    try { if (r.proc?.pid) process.kill(-r.proc.pid, 'SIGKILL') } catch { /* gone */ }
  }
})
