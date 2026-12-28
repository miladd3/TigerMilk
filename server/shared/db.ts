// SQLite storage (node:sqlite, no extra dependency). Only this module writes SQL.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { env } from './env.ts'

mkdirSync(dirname(env.dbFile), { recursive: true })
export const db = new DatabaseSync(env.dbFile)
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')

db.exec(`
  CREATE TABLE IF NOT EXISTS repos (
    id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    github TEXT, default_branch TEXT NOT NULL, created_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, repo_id INTEGER NOT NULL REFERENCES repos(id),
    title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL,
    base TEXT NOT NULL, branch TEXT, worktree TEXT, limit_until INTEGER,
    question TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    pr_number INTEGER, pr_url TEXT, review_key TEXT, feedback TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS specs (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id), goal TEXT NOT NULL,
    criteria TEXT NOT NULL, touch_map TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS spec_drafts (
    id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id), n INTEGER NOT NULL,
    original TEXT NOT NULL, current TEXT NOT NULL, page TEXT, format TEXT NOT NULL, prompt TEXT, at TEXT NOT NULL,
    key TEXT UNIQUE NOT NULL, UNIQUE (task_id, n));

  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id),
    stage TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, session_id TEXT,
    tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0,
    resume_at INTEGER, error TEXT, started_at TEXT NOT NULL, finished_at TEXT);

  CREATE TABLE IF NOT EXISTS run_events (
    id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id),
    at TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS run_prompts (
    id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id), at TEXT NOT NULL,
    agent TEXT NOT NULL, model TEXT NOT NULL, system TEXT NOT NULL, prompt TEXT NOT NULL,
    answer TEXT NOT NULL, resumed INTEGER NOT NULL);

  CREATE TABLE IF NOT EXISTS verify_reports (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id), report TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS approvals (
    id INTEGER PRIMARY KEY, task_id INTEGER, review_key TEXT, gate TEXT NOT NULL,
    decision TEXT NOT NULL, comment TEXT, at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS reviews (
    key TEXT PRIMARY KEY, repo TEXT NOT NULL, base TEXT NOT NULL, head TEXT NOT NULL,
    base_sha TEXT NOT NULL, head_sha TEXT NOT NULL, task_id INTEGER, pr_number INTEGER, pr_url TEXT,
    created_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS review_files (
    review_key TEXT NOT NULL, path TEXT NOT NULL, class_override TEXT, reviewed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (review_key, path));

  CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS ask_threads (
    id INTEGER PRIMARY KEY, review_key TEXT NOT NULL, file TEXT NOT NULL, symbol TEXT NOT NULL,
    session_id TEXT, messages TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS usage (
    provider TEXT PRIMARY KEY, utilization REAL, resets_at INTEGER, paused_until INTEGER,
    backoff_step INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS token_log (provider TEXT NOT NULL, at INTEGER NOT NULL, tokens INTEGER NOT NULL);

  CREATE TABLE IF NOT EXISTS task_messages (
    id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id), text TEXT NOT NULL,
    effect TEXT NOT NULL, at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS task_commits (
    sha TEXT NOT NULL, task_id INTEGER NOT NULL REFERENCES tasks(id), agent TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (task_id, sha));

  CREATE TABLE IF NOT EXISTS review_comments (
    id INTEGER PRIMARY KEY, review_key TEXT NOT NULL, file TEXT NOT NULL, line INTEGER, symbol TEXT,
    text TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS discussions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, repo_id INTEGER NOT NULL REFERENCES repos(id),
    title TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, base TEXT NOT NULL,
    branch TEXT, worktree TEXT, session_id TEXT, limit_until INTEGER,
    pr_number INTEGER, pr_url TEXT, pr_state TEXT, pushed_sha TEXT, review_key TEXT, checks TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS discussion_messages (
    id INTEGER PRIMARY KEY, discussion_id INTEGER NOT NULL REFERENCES discussions(id),
    role TEXT NOT NULL, text TEXT NOT NULL, answered INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS html_cards (
    key TEXT PRIMARY KEY, message_id INTEGER NOT NULL REFERENCES discussion_messages(id),
    n INTEGER NOT NULL, title TEXT NOT NULL, html TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
`)

/** Columns added after the first release: add them to databases created before. */
function addColumn(table: string, column: string, type: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
}
addColumn('repos', 'github_login', 'TEXT')
addColumn('tasks', 'parent_id', 'INTEGER')
addColumn('tasks', 'discussion_id', 'INTEGER')
/** The pipeline settings and prompts the task started with (JSON, tasks/stages.ts Setup). */
addColumn('tasks', 'setup', 'TEXT')
/** The stage (step:<name>) whose question blocks the task, when it is not the implementing agent's. */
addColumn('tasks', 'blocked_step', 'TEXT')
addColumn('runs', 'no_agent', 'INTEGER')
/** Set on the chat about a task's spec: it only reads, and it is not in the list of discussions. */
addColumn('discussions', 'task_id', 'INTEGER')
/** Picked by you; null = the default. */
addColumn('discussions', 'model', 'TEXT')
addColumn('discussions', 'effort', 'TEXT')
/** What a finished reply took (JSON, discussions.ts Work), on its last message. */
addColumn('discussion_messages', 'work', 'TEXT')
/** The spec as the agent wrote it, before the human edited it on the page. */
addColumn('specs', 'original', 'TEXT')
/** Which spec_drafts row (n) the spec is; null for specs from before drafts were kept. */
addColumn('specs', 'draft', 'INTEGER')
/** Set when the approval came from a message typed on the task (the timeline shows the message instead). */
addColumn('approvals', 'message_id', 'INTEGER')
/** The change a question is about (JSON list of block ids); null for a file or a name. */
addColumn('ask_threads', 'blocks', 'TEXT')
/** Subagents were saved under their old name. */
db.exec("UPDATE discussion_messages SET role = 'subagent' WHERE role = 'helper'")

export const now = () => new Date().toISOString()

/** Run fn in one transaction. */
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined
}

export function all<T>(sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}

export function run(sql: string, ...params: (string | number | null)[]): number {
  return Number(db.prepare(sql).run(...params).lastInsertRowid)
}

/** Set some columns of the row with this id. */
export function update(table: string, id: number, patch: object) {
  const cols = Object.entries(patch) as [string, string | number | null][]
  run(`UPDATE ${table} SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map(([, v]) => v), id)
}

export function cacheGet<T>(key: string): T | undefined {
  const row = get<{ value: string }>('SELECT value FROM cache WHERE key = ?', key)
  return row ? (JSON.parse(row.value) as T) : undefined
}

export function cacheSet(key: string, value: unknown) {
  run('INSERT OR REPLACE INTO cache (key, value) VALUES (?, ?)', key, JSON.stringify(value))
}
