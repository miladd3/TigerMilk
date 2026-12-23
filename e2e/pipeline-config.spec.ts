// A step of the repo's own stops the task and the human lets it go on; a run shows what its agent was sent.
import { test, expect } from '@playwright/test'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addRepoAndPick, createTask, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('own step asks, the task goes on, and the log shows the prompt', async ({ page }, info) => {
  const { talk } = fixture(info)
  const yaml = join(talk.pipe, 'tigermilk.yaml')
  const before = readFileSync(yaml, 'utf8')
  mkdirSync(join(talk.pipe, '.tigermilk/steps'), { recursive: true })
  writeFileSync(join(talk.pipe, '.tigermilk/steps/check.md'), 'Look for keys.\n')
  appendFileSync(yaml, 'skip: [spec]\nsteps:\n  - { name: check-keys, prompt: .tigermilk/steps/check.md }\n  - { name: docs-present, command: "test -f DOCS.md", on_fail: ask_me }\n')
  try {
    await addRepoAndPick(page, talk)
    await createTask(page, `Own steps ${info.project.name}`)
  } finally {
    writeFileSync(yaml, before)
  }
  await expect(page.getByText('docs-present stopped the task')).toBeVisible({ timeout: 20_000 })
  const run = page.locator('.task-thread-run', { hasText: 'check-keys' })
  await run.getByRole('button', { name: 'Log' }).click()
  await run.getByText('What the agent was sent').click()
  await expect(run.getByText('Look for keys.')).toBeVisible()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page, 'main button:visible')
  if (process.env.SHOTS) await page.screenshot({ path: `test-results/own-step-${info.project.name}.png`, fullPage: true })
  await page.getByRole('button', { name: 'Go on without a fix' }).click()
  await expect(page.getByRole('link', { name: 'Open review' })).toBeVisible({ timeout: 20_000 })
})
