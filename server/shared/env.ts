// Process settings from environment variables. Read once at startup.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// The names from before the app was called TigerMilk. Servers installed then still have them in their settings.
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('FACTORY_')) process.env[k.replace('FACTORY_', 'TIGERMILK_')] ??= v

const dataDir = resolve(process.env.TIGERMILK_DATA_DIR ?? 'data')
const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined
/** The GitHub token saved from the welcome page. */
const tokenFile = resolve(dataDir, 'github-token')
const savedToken = () => (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() || undefined : undefined)

export const env = {
  port: Number(process.env.PORT ?? 4317),
  host: process.env.HOST ?? '127.0.0.1',
  /** Optional single password (SPEC §3). Wins over one chosen on the welcome page. */
  password: process.env.TIGERMILK_PASSWORD || undefined,
  /** Stay locked until someone enters the setup code and chooses a password (server/setup/auth.ts). */
  setup: process.env.TIGERMILK_SETUP === '1',
  /** The commit that runs here, and how it was installed. Set by install.sh and the Docker image, not in a checkout. */
  version: process.env.TIGERMILK_VERSION || null,
  install: process.env.TIGERMILK_INSTALL || null,
  /** Extra host names the UI may be reached by when no password is set (comma separated). */
  allowedHosts: (process.env.TIGERMILK_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  dataDir,
  dbFile: resolve(process.env.TIGERMILK_DB ?? (existsSync(`${dataDir}/factory.db`) ? `${dataDir}/factory.db` : `${dataDir}/tigermilk.db`)),
  worktreeDir: resolve(process.env.TIGERMILK_WORKTREES ?? `${dataDir}/worktrees`),
  /** Where repositories picked from GitHub are cloned. */
  reposDir: resolve(process.env.TIGERMILK_REPOS ?? `${dataDir}/repos`),
  claudeBin: process.env.TIGERMILK_CLAUDE_BIN ?? 'claude',
  codexBin: process.env.TIGERMILK_CODEX_BIN ?? 'codex',
  models: {
    /** Labels, overview: cheap and fast. */
    fast: process.env.TIGERMILK_MODEL_FAST ?? 'haiku',
    /** Ask, spec, implement, review. */
    smart: process.env.TIGERMILK_MODEL_SMART ?? 'sonnet',
    codex: process.env.TIGERMILK_MODEL_CODEX || undefined,
  },
  /** Interactive (ask/explain) calls that may run at once, on top of background runs. */
  maxInteractive: Number(process.env.TIGERMILK_MAX_INTERACTIVE ?? 3),
  /** Discussions that may answer at once; they have their own slots, so a long answer never blocks Ask. */
  maxDiscussions: Number(process.env.TIGERMILK_MAX_DISCUSSIONS ?? 2),
  /** Token budget of one plan window, used only to estimate usage when the CLI doesn't report it. */
  windowTokens: Number(process.env.TIGERMILK_WINDOW_TOKENS ?? 0) || undefined,
  github: {
    api: (process.env.TIGERMILK_GITHUB_API ?? 'https://api.github.com').replace(/\/$/, ''),
    token: envToken ?? savedToken(),
    fromEnv: !!envToken,
    tokenFile,
  },
  /** Optional webhook for pause/resume notifications (ntfy-compatible POST). */
  notifyUrl: process.env.TIGERMILK_NOTIFY_URL || undefined,
  /** How often to check whether PRs were merged or closed on GitHub, ms. */
  prPollMs: Number(process.env.TIGERMILK_PR_POLL_MS ?? 120_000),
  /** Timeout for each verify command, ms. */
  verifyTimeoutMs: Number(process.env.TIGERMILK_VERIFY_TIMEOUT_MS ?? 10 * 60_000),
  /** How long a preview command may take to open its port, ms. */
  previewTimeoutMs: Number(process.env.TIGERMILK_PREVIEW_TIMEOUT_MS ?? 120_000),
  /** Base gap for retrying real errors, ms (tests set it low). */
  retryBaseMs: Number(process.env.TIGERMILK_RETRY_BASE_MS ?? 30_000),
  /** Waits when a limit message has no reset time: 15 min, 30 min, 1 h, … (tests set it low). */
  limitBackoffMs: Number(process.env.TIGERMILK_LIMIT_BACKOFF_MS ?? 15 * 60_000),
}
