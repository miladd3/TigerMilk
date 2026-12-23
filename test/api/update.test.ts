// TigerMilk notices a new version of itself and runs its installer.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addOrigin, git, makeRepo, startServer, tmp, waitFor, type TestServer } from '../helpers.ts'
import { startFakeGitHub } from '../fakes/fake-github.ts'

const stops: (() => Promise<void>)[] = []
after(() => Promise.all(stops.map((stop) => stop())))

// TigerMilk's repository on GitHub: the version that runs, then a branch merged on top of it.
const src = makeRepo({ 'install.sh': '# old installer\n' })
const old = git(src, 'rev-parse', 'HEAD')
git(src, 'checkout', '-q', '-b', 'work')
writeFileSync(join(src, 'install.sh'), '# new installer\n')
git(src, 'commit', '-q', '-am', 'Add a thing\n\nMore about it')
git(src, 'checkout', '-q', 'main')
git(src, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'work')
const newest = git(src, 'rev-parse', 'HEAD')
const gh = await startFakeGitHub({ repos: { 'miladd3/tigermilk': addOrigin(src) }, token: 'secret-token' })
stops.push(gh.close)

async function server(env: Record<string, string>): Promise<TestServer> {
  const s = await startServer({ TIGERMILK_GITHUB_API: gh.url, GITHUB_TOKEN: 'secret-token', TIGERMILK_VERSION: old, TIGERMILK_INSTALL: 'native', ...env })
  stops.push(s.stop)
  return s
}

/** A folder with a systemd-run that keeps its arguments and environment, then runs `then`. */
function fakeSystemd(then: string) {
  const dir = tmp('tigermilk-systemd-')
  writeFileSync(join(dir, 'systemd-run'), `#!/bin/sh\nenv >'${dir}/env'\nprintf '%s\\n' "$@" >'${dir}/args'\n${then}\n`, { mode: 0o755 })
  return { dir, PATH: `${dir}:${process.env.PATH}`, args: () => readFileSync(join(dir, 'args'), 'utf8').trim().split('\n') }
}

test('a new version is offered with what changed, and without sending the token', async () => {
  const s = await server({})
  const u = await s.api('GET', '/api/update')
  assert.equal(u.version, old)
  assert.equal(u.latest.sha, newest)
  assert.deepEqual(u.latest.changes, ['Add a thing'], 'merge commits say nothing')
  assert.equal(u.canUpdate, true)
  assert.ok(gh.requests.every((r) => !r.auth))
})

test('nothing is offered when up to date, in a checkout, or when GitHub does not answer', async () => {
  assert.equal((await (await server({ TIGERMILK_VERSION: newest })).api('GET', '/api/update')).latest, null)
  const checkout = await server({ TIGERMILK_VERSION: '', TIGERMILK_INSTALL: '' })
  assert.equal((await checkout.api('GET', '/api/update')).latest, null)
  assert.equal((await checkout.raw('POST', '/api/update')).status, 409)
  assert.equal((await (await server({ TIGERMILK_GITHUB_API: 'http://127.0.0.1:1' })).api('GET', '/api/update')).latest, null)
})

test('Docker shows the new version but cannot install it', async () => {
  const s = await server({ TIGERMILK_INSTALL: 'docker' })
  const u = await s.api('GET', '/api/update')
  assert.equal(u.latest.sha, newest)
  assert.equal(u.canUpdate, false)
  assert.equal((await s.raw('POST', '/api/update')).status, 409)
})

test('the update runs the installer of the new version, outside TigerMilk and without its secrets', async () => {
  const systemd = fakeSystemd('sleep 30')
  const s = await server({ PATH: systemd.PATH })
  await s.api('GET', '/api/update')
  assert.equal((await s.api('POST', '/api/update')).updating, true)
  assert.equal((await s.api('POST', '/api/update')).updating, true, 'a second press changes nothing')
  await waitFor(() => existsSync(join(systemd.dir, 'args')) && systemd.args().includes('--native'))
  assert.ok(systemd.args().includes('--user'))
  assert.ok(systemd.args().includes(`--setenv=TIGERMILK_REF=${newest}`))
  assert.equal(readFileSync(join(s.dataDir, 'update.sh'), 'utf8').trim(), '# new installer')
  assert.ok(!readFileSync(join(systemd.dir, 'env'), 'utf8').includes('secret-token'))
})

test('a failed update says why, and can be tried again', async () => {
  const s = await server({ PATH: fakeSystemd('echo "Failed to connect to bus" >&2; exit 1').PATH })
  await s.api('GET', '/api/update')
  await s.api('POST', '/api/update')
  const u = await waitFor(async () => {
    const now = await s.api('GET', '/api/update')
    return now.error && now
  })
  assert.equal(u.error, 'Failed to connect to bus')
  assert.equal(u.updating, false)
  // What install.sh says itself wins, in color or not, also after a restart.
  writeFileSync(join(s.dataDir, 'update.log'), `${newest}\n→ Building\n\x1b[31m✗ The build failed.\x1b[0m\n`)
  assert.equal((await s.api('GET', '/api/update')).error, 'The build failed.')
  writeFileSync(join(s.dataDir, 'update.log'), `${old}\n✗ The build failed.\n`)
  assert.equal((await s.api('GET', '/api/update')).error, null, 'an older try is forgotten')
})
