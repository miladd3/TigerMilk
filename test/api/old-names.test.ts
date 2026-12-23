// This app was called Factory. Servers and repositories from then keep working with the old names.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { classify, parseConfig } from '../../server/repos/config.ts'
import { read } from '../../server/shared/prompts.ts'
import { splitTask } from '../../shared/taskdraft.ts'
import { git, makeRepo, startServer, tmp } from '../helpers.ts'
import type { ConfigDoc, Repo } from '../../shared/types.ts'

const stops: (() => Promise<void>)[] = []
after(() => Promise.all(stops.map((stop) => stop())))

const settings = async (path: string) => {
  const s = await startServer()
  stops.push(s.stop)
  const { id } = await s.api<Repo>('POST', '/api/repos', { path })
  return { s, url: `/api/repos/${id}/config` }
}

test('a repository with factory.yaml keeps using and saving that file', async () => {
  const repo = makeRepo({ 'factory.yaml': 'version: 1\nlimits: { max_retries: 7 }\n' })
  const { s, url } = await settings(repo)
  const doc = await s.api<ConfigDoc>('GET', url)
  assert.equal(doc.file, 'factory.yaml')
  assert.equal(doc.config.limits.max_retries, 7)
  await s.api('PUT', url, { text: 'version: 1\nlimits: { max_retries: 8 }\n', commit: true })
  assert.match(readFileSync(join(repo, 'factory.yaml'), 'utf8'), /max_retries: 8/)
  assert.ok(!existsSync(join(repo, 'tigermilk.yaml')))
  assert.equal(git(repo, 'log', '-1', '--format=%s'), 'tigermilk: update factory.yaml')
})

test('tigermilk.yaml wins over factory.yaml', async () => {
  const repo = makeRepo({ 'factory.yaml': 'limits: { max_retries: 7 }\n', 'tigermilk.yaml': 'limits: { max_retries: 9 }\n' })
  const { s, url } = await settings(repo)
  const doc = await s.api<ConfigDoc>('GET', url)
  assert.equal(doc.file, 'tigermilk.yaml')
  assert.equal(doc.config.limits.max_retries, 9)
})

test('prompts and steps in .factory still work, and a change to them is important', () => {
  const repo = makeRepo({ '.factory/prompts/resume-limit.md': 'Go on.\n', '.factory/steps/look.md': 'Look.\n' })
  const { config, problems } = parseConfig('steps:\n  - { name: look, prompt: .factory/steps/look.md }\n')
  assert.deepEqual(problems, [])
  assert.deepEqual(read(repo, config), { set: { own: { 'resume-limit': 'Go on.\n' }, steps: { look: 'Look.' } }, problems: [] })
  for (const path of ['factory.yaml', '.factory/steps/look.md', 'tigermilk.yaml', '.tigermilk/a.md']) assert.equal(classify(path, config).class, 'important')
})

test('a server with FACTORY_ settings and factory.db starts with both', async () => {
  const first = await startServer()
  await first.api('POST', '/api/repos', { path: makeRepo({ 'a.txt': 'a' }) })
  await first.stop()
  const dataDir = tmp('tigermilk-old-')
  for (const end of ['', '-wal', '-shm']) {
    const from = join(first.dataDir, `tigermilk.db${end}`)
    if (existsSync(from)) renameSync(from, join(dataDir, `factory.db${end}`))
  }
  const s = await startServer({ TIGERMILK_DATA_DIR: undefined, FACTORY_DATA_DIR: dataDir })
  stops.push(s.stop)
  assert.equal((await s.api<Repo[]>('GET', '/api/repos')).length, 1)
  assert.ok(!existsSync(join(dataDir, 'tigermilk.db')))
})

test('a task written with the old block name is still read', () => {
  assert.equal(splitTask('```factory-task\nCap the wait\n```').task?.title, 'Cap the wait')
})
