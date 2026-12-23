// Notices when main has something newer than what runs here, and updates to it by running install.sh.
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as db from '../shared/db.ts'
import { safeEnv } from '../shared/childenv.ts'
import { env } from '../shared/env.ts'
import { HttpError } from '../repos/repos.ts'
import type { NewVersion, UpdateState } from '../../shared/types.ts'

const REPO = 'miladd3/tigermilk'
/** GitHub allows 60 questions an hour without a token. */
const CHECK_EVERY_MS = 3 * 60_000
/** The commit being installed on the first line, then what install.sh printed. Read again after the restart. */
const LOG = join(env.dataDir, 'update.log')
const SCRIPT = join(env.dataDir, 'update.sh')

let latest: NewVersion | null = null
let checkedAt = 0
let updating = false

/** Without a token: TigerMilk's repository is public, and the saved token may not cover it. */
async function github(path: string, accept = 'application/vnd.github+json') {
  const res = await fetch(`${env.github.api}/repos/${REPO}${path}`, { headers: { accept, 'user-agent': 'tigermilk' }, signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new HttpError(502, `GitHub ${path}: ${res.status}`)
  return res
}

async function check() {
  if (!env.version || updating || Date.now() - checkedAt < CHECK_EVERY_MS) return
  checkedAt = Date.now()
  try {
    const { commits } = await (await github(`/compare/${env.version}...main`)).json() as { commits: { sha: string; parents: unknown[]; commit: { message: string } }[] }
    latest = commits.length ? {
      sha: commits.at(-1)!.sha,
      changes: commits.filter((c) => c.parents.length < 2).map((c) => c.commit.message.split('\n')[0]).reverse(),
      url: `https://github.com/${REPO}/compare/${env.version}...${commits.at(-1)!.sha}`,
    } : null
  } catch (e) {
    console.warn('[update] could not check for a new version:', (e as Error).message)
  }
}

/** Why the last try to install `latest` failed: the line install.sh marks with ✗. */
function lastError(): string | null {
  if (updating || !latest || !existsSync(LOG)) return null
  const [sha, ...lines] = readFileSync(LOG, 'utf8').replace(/\x1b\[\d*m/g, '').split('\n')
  if (sha !== latest.sha) return null
  return lines.findLast((l) => l.startsWith('✗'))?.slice(2) ?? null
}

const running = (table: 'runs' | 'discussions') => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE status = 'running'`)!.n

export async function state(): Promise<UpdateState> {
  await check()
  return {
    version: env.version, canUpdate: env.install === 'native', latest, updating, error: lastError(),
    tasksRunning: running('runs'), discussionsRunning: running('discussions'),
  }
}

export async function start(): Promise<UpdateState> {
  if (env.install !== 'native') throw new HttpError(409, 'TigerMilk can only update itself when it was installed with --native.')
  if (!latest) throw new HttpError(409, 'There is no new version.')
  if (!updating) {
    updating = true
    try {
      const script = await (await github(`/contents/install.sh?ref=${latest.sha}`, 'application/vnd.github.raw+json')).text()
      writeFileSync(SCRIPT, script)
      writeFileSync(LOG, `${latest.sha}\n`)
      install(latest.sha)
    } catch (e) {
      updating = false
      throw e
    }
  }
  return state()
}

/** In a systemd unit of its own, because install.sh restarts TigerMilk, and that kills TigerMilk's own children. */
function install(sha: string) {
  execFile('systemd-run', [
    '--user', '--unit=tigermilk-update', '--collect', '--wait', '--quiet',
    `--property=StandardOutput=append:${LOG}`, `--property=StandardError=append:${LOG}`,
    // Same folders and tools as the install that runs now: this file is in <data home>/tigermilk/app/server/update.
    `--setenv=XDG_DATA_HOME=${resolve(import.meta.dirname, '../../../..')}`, `--setenv=PATH=${process.env.PATH}`,
    `--setenv=TIGERMILK_REF=${sha}`,
    'sh', SCRIPT, '--native',
  ], { env: safeEnv() }, (error, _, stderr) => {
    // Only reached when the update failed: a good one has restarted TigerMilk by now.
    updating = false
    if (!lastError()) appendFileSync(LOG, `✗ ${stderr.trim() || error?.message.split('\n')[0] || 'The update stopped early.'}\n`)
  })
}
