// Several GitHub accounts at once: each repository uses the one that has access.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addOrigin, git, makeRepo, startServer, tmp, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'
import type { Connections } from '../../shared/types.ts'

const origin = () => {
  const src = makeRepo({ 'a.txt': 'one\n' })
  const bare = addOrigin(src)
  git(src, 'checkout', '-q', '-b', 'topic')
  git(src, 'commit', '-q', '--allow-empty', '-m', 'topic')
  git(src, 'push', '-q', 'origin', 'topic')
  return bare
}
const gh = await startFakeGitHub({
  repos: { 'milo/hobby': origin(), 'acme/shop': origin(), 'acme/docs': origin() }, token: 'unused-token',
  others: {
    'token-private': { login: 'milo', write: ['milo/hobby', 'acme/docs'], read: ['acme/shop'] },
    'token-of-work': { login: 'milo-work', write: ['acme/shop', 'acme/docs'] },
  },
})
after(() => gh.close())
const servers: TestServer[] = []
after(() => Promise.all(servers.map((s) => s.stop())))
async function server(env: Record<string, string> = {}) {
  const s = await startServer({ TIGERMILK_GITHUB_API: gh.url, GITHUB_TOKEN: '', GH_TOKEN: '', ...env })
  servers.push(s)
  return s
}
const logins = (c: Connections) => c.github.map((a) => a.login)
/** Who made the last request that starts like this. */
const by = (method: string, path: string) => gh.requests.filter((r) => r.method === method && r.path.startsWith(path)).at(-1)?.auth?.replace('Bearer ', '')

test('two accounts: both lists, and each repository with the account that may change it', async () => {
  const s = await server()
  await s.api('POST', '/api/connect/github', { token: 'token-private' })
  const c = await s.api<Connections>('POST', '/api/connect/github', { token: 'token-of-work' })
  assert.deepEqual(logins(c), ['milo', 'milo-work'])
  assert.deepEqual(logins(await s.api('POST', '/api/connect/github', { token: 'token-of-work' })), ['milo', 'milo-work'], 'the same token once')
  assert.ok(!JSON.stringify(c).includes('token-'), 'no token leaves the server')
  assert.equal(statSync(join(s.dataDir, 'github-token')).mode & 0o777, 0o600)
  assert.deepEqual((await s.api('GET', '/api/connect/github/repos')).map((r: { slug: string }) => r.slug).sort(), ['acme/docs', 'acme/shop', 'milo/hobby'])

  // milo can see acme/shop but not merge there.
  gh.addPull('acme/shop', { title: 'Topic', head: 'topic', base: 'main' })
  const shop = await s.api('POST', '/api/repos/clone', { slug: 'acme/shop' })
  const d = await s.api('POST', '/api/reviews/pull', { repo: shop.path, number: 1 })
  assert.equal(d.pr.number, 1)
  assert.equal((await s.api('POST', '/api/repos/clone', { slug: 'milo/hobby' })).github, 'milo/hobby')
  assert.equal(by('GET', '/repos/milo/hobby'), 'token-private')

  // Both may change acme/docs, so the settings decide.
  const docs = await s.api('POST', '/api/repos/clone', { slug: 'acme/docs' })
  gh.addPull('acme/docs', { title: 'Topic', head: 'topic', base: 'main' })
  for (const [githubLogin, token] of [['milo-work', 'token-of-work'], ['milo', 'token-private']]) {
    assert.equal((await s.api('PATCH', `/api/repos/${docs.id}`, { githubLogin })).githubLogin, githubLogin)
    await s.api('POST', '/api/reviews/pull', { repo: docs.path, number: 1 })
    assert.equal(by('GET', '/repos/acme/docs/pulls/1'), token)
  }

  // Removing one keeps the other, and a repository set to the removed one still works.
  const left = await s.api<Connections>('DELETE', `/api/connect/github/${c.github[0].id}`)
  assert.deepEqual(logins(left), ['milo-work'])
  await s.api('POST', '/api/reviews/pull', { repo: docs.path, number: 1 })
  assert.equal(by('GET', '/repos/acme/docs/pulls/1'), 'token-of-work')
  assert.deepEqual((await s.api<Connections>('DELETE', `/api/connect/github/${left.github[0].id}`)).github, [])
  assert.ok(!existsSync(join(s.dataDir, 'github-token')))
})

test('a token saved before there could be several still works, next to GITHUB_TOKEN', async () => {
  const dataDir = tmp()
  writeFileSync(join(dataDir, 'github-token'), 'token-private')
  const s = await server({ TIGERMILK_DATA_DIR: dataDir, GITHUB_TOKEN: 'token-of-work' })
  const { github } = await s.api<Connections>('GET', '/api/connect')
  assert.deepEqual(github.map(({ login, fromEnv }) => ({ login, fromEnv })), [{ login: 'milo-work', fromEnv: true }, { login: 'milo', fromEnv: false }])
  assert.equal((await s.raw('DELETE', `/api/connect/github/${github[0].id}`)).status, 409)
  assert.equal(readFileSync(join(dataDir, 'github-token'), 'utf8'), 'token-private')
})

test('a refused token is shown as such, and does not get in the way', async () => {
  const dataDir = tmp()
  writeFileSync(join(dataDir, 'github-token'), 'token-expired\ntoken-of-work')
  const s = await server({ TIGERMILK_DATA_DIR: dataDir })
  const { github } = await s.api<Connections>('GET', '/api/connect')
  assert.match(github[0].error!, /refuses this token/)
  assert.equal(github[1].login, 'milo-work')
  assert.equal((await s.api('GET', '/api/connect/github/repos')).length, 2)
  assert.equal((await s.api('POST', '/api/repos/clone', { slug: 'acme/shop' })).github, 'acme/shop')
})

test('what one account may not do, the next one does', async () => {
  process.env.TIGERMILK_GITHUB_API = gh.url
  process.env.TIGERMILK_DATA_DIR = tmp()
  delete process.env.GH_TOKEN
  process.env.GITHUB_TOKEN = 'token-private'
  writeFileSync(join(process.env.TIGERMILK_DATA_DIR, 'github-token'), 'token-of-work')
  const { host } = await import('../../server/shared/github.ts')
  const { withToken } = await import('../../server/shared/github-accounts.ts')
  await host.mergePull('acme/shop', 1, 'merge')
  assert.equal(by('PUT', '/repos/acme/shop/pulls/1/merge'), 'token-of-work')
  await host.getRepo('acme/shop')
  assert.equal(by('GET', '/repos/acme/shop'), 'token-of-work', 'the one that worked goes first')

  // The same for git, which only says it in words. Any other failure is not tried again.
  const tried: (string | undefined)[] = []
  const said = (message: string) => withToken('acme/other', async (token) => { tried.push(token); if (token !== 'token-of-work') throw new Error(message) })
  await said('git push failed: fatal: unable to access: The requested URL returned error: 403')
  assert.deepEqual(tried.splice(0), ['token-private', 'token-of-work'])
  await assert.rejects(withToken('acme/more', async (token) => { tried.push(token); throw new Error('git push failed: ! [rejected] topic (stale info)') }), /stale info/)
  assert.deepEqual(tried, ['token-private'])
})
