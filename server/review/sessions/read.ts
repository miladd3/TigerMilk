// Finds the session logs on this machine that may have written the change, and parses them (claude.ts, codex.ts,
// copilot.ts). Only logs of the repository under review, or another clone of it, are kept.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import * as git from '../../shared/git.ts'
import { MAX_FILE, MAX_FILES, slash, type Session, type SessionEdit } from './common.ts'
import { parseClaude } from './claude.ts'
import { parseCodex } from './codex.ts'
import { parseCopilotChat, parseCopilotEvents, vscodeUserDirs, workspaceFolder } from './copilot.ts'

/** Log files (.jsonl, or `exts`) under `dir`, `depth` folders deep at most, changed since `since` (ms). */
function logFiles(dir: string, depth: number, since: number, out: string[] = [], exts = ['.jsonl']): string[] {
  if (out.length >= MAX_FILES || !existsSync(dir)) return out
  let entries: import('node:fs').Dirent[]
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory() && depth > 0) logFiles(p, depth - 1, since, out, exts)
    else if (e.isFile() && exts.some((x) => e.name.endsWith(x))) {
      try {
        const st = statSync(p)
        if (st.mtimeMs >= since && st.size <= MAX_FILE) out.push(p)
      } catch { /* gone */ }
    }
  }
  return out
}

export interface ReadOptions {
  /** The repository under review. Only edits made in it, or in another clone of it, are kept. */
  repo: string
  /** Only logs changed since this time (ms). */
  since: number
  /** Only logs that mention one of these file names: a fast way to skip unrelated sessions. */
  names: string[]
  claudeDir?: string
  codexDir?: string
  /** VS Code User folders (…/Code/User) to read Copilot chats from. */
  vscodeDirs?: string[]
  copilotCliDir?: string
  /** Leave out sessions that worked in this folder. */
  skip?: (cwd: string) => boolean
  /** Which repository a folder belongs to. Default: asks git (see repoCheck). */
  check?: RepoCheck
}

export const sessionsOff = () => /^(0|off|false|no)$/i.test(process.env.TIGERMILK_SESSIONS ?? '')

/** 'same': the repository under review, or another clone of it. 'other': a different repository. 'none': not in a
 *  git repository, or the folder is gone. */
export type RepoMatch = 'same' | 'other' | 'none'

export type RepoCheck = (dir: string) => Promise<RepoMatch>

const inside = (p: string, root: string) => { const a = slash(p); const r = slash(root); return a === r || a.startsWith(`${r}/`) }

/** A remote URL without what differs between clones: protocol, user, ".git", case. */
const normUrl = (u: string) => u.trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '').replace(':', '/').replace(/\.git$/, '').replace(/\/$/, '')

/** Tells which repository a folder belongs to, by asking git: the same one as `repo` when it shares a root commit or
 *  the origin URL. Results are kept per folder, so each folder costs a few git calls once. */
export function repoCheck(repo: string, rev = 'HEAD'): RepoCheck {
  const ours = (async () => ({ roots: new Set(await git.rootCommits(repo, rev)), url: normUrl((await git.remoteUrl(repo)) ?? '') }))()
  const byTop = new Map<string, Promise<RepoMatch>>()
  const byDir = new Map<string, Promise<RepoMatch>>()
  const judge = async (top: string): Promise<RepoMatch> => {
    if (inside(top, repo)) return 'same'
    const o = await ours
    const [roots, url] = await Promise.all([git.rootCommits(top), git.remoteUrl(top)])
    return roots.some((r) => o.roots.has(r)) || (!!url && normUrl(url) === o.url) ? 'same' : 'other'
  }
  return (dir) => {
    if (inside(dir, repo)) return Promise.resolve('same')
    let p = byDir.get(dir)
    if (!p) {
      p = (async () => {
        let d = dir
        while (!existsSync(d)) { const up = dirname(d); if (up === d) return 'none'; d = up }
        const top = await git.topLevel(d).catch(() => undefined)
        if (!top) return 'none'
        let t = byTop.get(top)
        if (!t) byTop.set(top, (t = judge(top)))
        return t
      })()
      byDir.set(dir, p)
    }
    return p
  }
}

/** The folder the session worked in, from the first part of its log, without reading the whole file. */
async function cwdHint(file: string): Promise<string> {
  let fh: import('node:fs/promises').FileHandle | undefined
  try {
    fh = await open(file, 'r')
    const buf = Buffer.alloc(64 * 1024)
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    const m = buf.subarray(0, bytesRead).toString('utf8').match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/)
    return m ? JSON.parse(`"${m[1]}"`) : ''
  } catch { return '' } finally { await fh?.close() }
}

type Parse = (text: string) => Session

interface CachedLog { mtimeMs: number; size: number; session: Session }

/** Parsed logs, by path: a log is parsed again only when it changed. */
const parsed = new Map<string, CachedLog>()

/** Let the server answer requests between two big logs. */
const breathe = () => new Promise<void>((r) => setImmediate(r))

/** The sessions on this machine that edited these files in this repository (or another clone of it). Reads in the
 *  background: logs of other repositories are skipped from their first lines, and parsed logs are kept until they change. */
export async function readSessions(o: ReadOptions): Promise<Session[]> {
  const claudeDir = o.claudeDir ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')
  const codexDir = o.codexDir ?? join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
  const check = o.check ?? repoCheck(o.repo)
  const names = [...new Set(o.names.map((n) => basename(n)))]

  // Every log that may matter, with how to parse it and the folder it was made in when that's known up front.
  const logs: { file: string; parse: Parse; cwd?: string; parent?: string }[] = []
  for (const file of logFiles(claudeDir, 3, o.since)) {
    const sub = file.match(/[\\/]([^\\/]+)[\\/]subagents[\\/][^\\/]+\.jsonl$/)
    logs.push(sub ? { file, parent: sub[1], parse: (t) => parseClaude(t, '', false) } : { file, parse: (t) => parseClaude(t, basename(file, '.jsonl')) })
  }
  for (const file of logFiles(codexDir, 4, o.since)) logs.push({ file, parse: (t) => parseCodex(t, basename(file, '.jsonl')) })
  for (const user of o.vscodeDirs ?? vscodeUserDirs()) {
    const ws = join(user, 'workspaceStorage')
    let hashes: string[] = []
    try { hashes = readdirSync(ws) } catch { /* no VS Code here */ }
    const folders = [...hashes.map((h) => ({ dir: join(ws, h), cwd: workspaceFolder(join(ws, h)) })),
      { dir: join(user, 'globalStorage'), cwd: '' }]
    for (const { dir, cwd } of folders) {
      for (const file of [...logFiles(join(dir, 'chatSessions'), 0, o.since, [], ['.json', '.jsonl']),
        ...logFiles(join(dir, 'emptyWindowChatSessions'), 0, o.since, [], ['.json', '.jsonl'])])
        logs.push({ file, cwd, parse: (t) => parseCopilotChat(t, basename(file).replace(/\.jsonl?$/, ''), cwd) })
      for (const file of logFiles(join(dir, 'GitHub.copilot-chat', 'transcripts'), 0, o.since))
        logs.push({ file, cwd, parse: (t) => parseCopilotEvents(t, basename(file, '.jsonl'), cwd) })
    }
  }
  const cli = o.copilotCliDir ?? join(process.env.COPILOT_HOME ?? join(homedir(), '.copilot'), 'session-state')
  for (const file of logFiles(cli, 2, o.since))
    logs.push({ file, parse: (t) => parseCopilotEvents(t, basename(file) === 'events.jsonl' ? basename(dirname(file)) : basename(file, '.jsonl'), '') })

  const read = async (l: typeof logs[number]): Promise<Session | undefined> => {
    let st: import('node:fs').Stats
    try { st = await stat(l.file) } catch { return undefined }
    const hit = parsed.get(l.file)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.session
    // Made in another repository: skip it without reading the rest. (Not when the folder isn't a repository, e.g.
    // the home folder: the agent may still have edited this repository by its full path.)
    const cwd = l.cwd ?? await cwdHint(l.file)
    if (cwd && await check(cwd) === 'other') return undefined
    let text: string
    try { text = await readFile(l.file, 'utf8') } catch { return undefined }
    if (!names.some((n) => text.includes(n))) return undefined
    const session = l.parse(text)
    parsed.set(l.file, { mtimeMs: st.mtimeMs, size: st.size, session })
    await breathe()
    return session
  }

  /** A copy with only the edits made in this repository or a clone of it. A clone's edits are marked: they match by
   *  the end of their path. An edit whose folder isn't known can't be placed, so it's left out. */
  const ownEdits = async (s: Session): Promise<Session> => {
    const edits: SessionEdit[] = []
    for (const e of s.edits) {
      if (!isAbsolute(e.file) && !s.cwd) continue
      const abs = isAbsolute(e.file) ? e.file : resolve(s.cwd, e.file)
      if (inside(abs, o.repo)) edits.push(e)
      else if (await check(dirname(abs)) === 'same') edits.push({ ...e, clone: true })
    }
    return { ...s, prompts: [...s.prompts], edits }
  }

  const out: Session[] = []
  const subagents: { parent: string; s: Session }[] = []
  for (const l of logs) {
    const s = await read(l)
    if (!s || o.skip?.(s.cwd)) continue
    const own = await ownEdits(s)
    if (l.parent) subagents.push({ parent: l.parent, s: own })
    else out.push(own)
  }
  // A subagent's edits belong to the prompt its parent session was working on at the time.
  for (const { parent, s } of subagents) {
    const p = out.find((x) => x.agent === 'claude' && x.id === parent)
    if (!p) continue
    for (const e of s.edits) {
      const before = e.at ? p.prompts.filter((x) => x.at && x.at <= e.at!).length - 1 : p.prompts.length - 1
      p.edits.push({ ...e, prompt: before })
    }
  }
  // Copilot can log one edit twice (a tool call and its edit part): drop exact repeats.
  for (const s of out) {
    const seen = new Set<string>()
    s.edits = s.edits.filter((e) => {
      const k = JSON.stringify([e.file, e.prompt, e.added, e.removed])
      return !seen.has(k) && (seen.add(k), true)
    })
  }
  return out.filter((s) => s.edits.length)
}
