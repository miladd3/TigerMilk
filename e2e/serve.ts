// Starts TigerMilk for Playwright: throwaway data dir and repos, fake claude/codex CLIs, fake GitHub.
// Writes the fixture paths to e2e/.fixture.json for the tests.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, addOrigin, git, makeRepo, makeShop, tmp, writeSession } from '../test/helpers.ts'
import { startFakeGitHub } from '../test/fakes/fake-github.ts'

const dataDir = tmp('tigermilk-e2e-')
const PIPELINE_YAML = `version: 1
agents: { default: claude, spec: claude, implement: claude, review: codex }
limits: { max_parallel_runs: 2, reserve_for_review: 85%, max_retries: 2 }
importance:
  - path: "src/billing/**/*.test.*"
    class: boring
  - path: "src/billing/**"
    class: important
  - default: boring
  - ai_flags: true
gates: { spec_approval: true, code_review: important_only, merge: human }
verify:
  commands: ["test -f src/billing/feature.ts"]
git: { host: github, branch_prefix: tigermilk/ }
preview: { command: "node preview.mjs", path: / }
`
// The app the preview runs: lists the billing files, so the task's branch and the base look different.
const PREVIEW_APP = `import { createServer } from 'node:http'
import { readdirSync } from 'node:fs'
createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<h1>Billing files</h1><ul>' + readdirSync('src/billing').sort().map((f) => '<li>' + f + '</li>').join('') + '</ul>') })
  .listen(Number(process.env.PORT), '127.0.0.1')
`
const fixture: Record<string, unknown> = { dataDir }
const repos: Record<string, string> = {}
for (const project of ['desktop', 'mobile']) {
  const shop = makeShop(join(dataDir, `shop-${project}`))
  writeSession(join(dataDir, 'claude'), shop, 'tigermilk/retry-charges', 'Retry a charge when the payment provider is down',
    ['src/billing/charge.ts', 'src/billing/retry.ts', 'src/billing/stripe.ts', 'src/types/payment.ts', 'src/billing/__tests__/charge.test.ts', 'src/billing/__tests__/retry.test.ts'])
  const pipe = makeRepo({ 'tigermilk.yaml': PIPELINE_YAML, 'preview.mjs': PREVIEW_APP, 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n' }, join(dataDir, `pipe-${project}`))
  const bare = addOrigin(pipe)
  git(pipe, 'push', '-q', 'origin', 'main')
  repos[`me/pipe-${project}`] = bare
  // A second repo for conversation.spec.ts, so its merges never conflict with pipeline.spec.ts's.
  const talk = makeRepo({ 'tigermilk.yaml': PIPELINE_YAML, 'preview.mjs': PREVIEW_APP, 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n' }, join(dataDir, `talk-${project}`))
  repos[`me/talk-${project}`] = addOrigin(talk)
  git(talk, 'push', '-q', 'origin', 'main')
  // And one for discussions.spec.ts, for the same reason.
  const chat = makeRepo({ 'tigermilk.yaml': PIPELINE_YAML, 'src/billing/charge.ts': 'export function charge() {\n  return 1\n}\n' }, join(dataDir, `chat-${project}`))
  repos[`me/chat-${project}`] = addOrigin(chat)
  git(chat, 'push', '-q', 'origin', 'main')
  fixture[project] = { shop, pipe, slug: `me/pipe-${project}`, talk: { pipe: talk, slug: `me/talk-${project}` }, chat: { pipe: chat, slug: `me/chat-${project}` } }
}
// TigerMilk's own repository, with one version newer than the one that runs here.
const own = makeRepo({ 'install.sh': 'echo hi\n' }, join(dataDir, 'own'))
const version = git(own, 'rev-parse', 'HEAD')
git(own, 'commit', '-q', '--allow-empty', '-m', 'Review: say why each change was made')
repos['miladd3/tigermilk'] = addOrigin(own)
// Stands in for systemd: the update "fails" after a moment, so the page can be used again by the next test.
writeFileSync(join(dataDir, 'systemd-run'), `#!/bin/sh\nsleep 2\necho '✗ The build failed.' >>'${dataDir}/update.log'\nexit 1\n`, { mode: 0o755 })
const gh = await startFakeGitHub({ repos, token: 'e2e-token' })

Object.assign(process.env, {
  PORT: process.env.E2E_PORT ?? '4399',
  HOST: '127.0.0.1',
  TIGERMILK_DATA_DIR: dataDir,
  TIGERMILK_CLAUDE_BIN: join(ROOT, 'test/fakes/fake-claude.ts'),
  TIGERMILK_CODEX_BIN: join(ROOT, 'test/fakes/fake-codex.ts'),
  FAKE_AGENT_DIR: join(dataDir, 'agent'),
  // No session logs of the machine's own agents in the tests.
  CLAUDE_CONFIG_DIR: join(dataDir, 'claude'),
  CODEX_HOME: join(dataDir, 'codex'),
  COPILOT_HOME: join(dataDir, 'copilot'),
  TIGERMILK_VSCODE_USER: join(dataDir, 'vscode'),
  TIGERMILK_GITHUB_API: gh.url,
  GITHUB_TOKEN: 'e2e-token',
  TIGERMILK_RETRY_BASE_MS: '100',
  TIGERMILK_VERSION: version,
  TIGERMILK_INSTALL: 'native',
  PATH: `${dataDir}:${process.env.PATH}`,
})
writeFileSync(join(ROOT, 'e2e/.fixture.json'), JSON.stringify(fixture, null, 2))
await import('../server/main.ts')
