// A fresh, locked server: welcome page, Claude, GitHub, a repository, then signing in again. Both sizes.
import { test, expect } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addOrigin, makeRepo, startServer } from '../test/helpers.ts'
import { startFakeGitHub } from '../test/fakes/fake-github.ts'
import { expectNoSideScroll, expectTapTargets, isMobile } from './fixture.ts'

test('set up a fresh server from the browser', async ({ page }, info) => {
  const gh = await startFakeGitHub({ repos: { 'me/app': addOrigin(makeRepo({ 'a.txt': 'x\n' })) }, token: 'github_pat_good',
    others: { github_pat_work: { login: 'me-at-work', write: ['me/app'] } } })
  const s = await startServer({ TIGERMILK_SETUP: '1', TIGERMILK_PASSWORD: '', GITHUB_TOKEN: '', GH_TOKEN: '', TIGERMILK_GITHUB_API: gh.url, FAKE_CLAUDE_LOGGED_OUT: '1' })
  const shot = (n: string) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS_DIR ?? 'test-results/shots'}/${info.project.name}-${n}.png`, fullPage: true })
  try {
    await page.goto(`${s.url}/discussions`)
    await expect(page).toHaveURL(/\/welcome$/)
    await shot('welcome-1')
    await page.getByLabel('Setup code').fill('WRNG-CODE')
    await page.getByLabel('New password').fill('long enough')
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByText('That setup code is not right.')).toBeVisible()
    await page.getByLabel('Setup code').fill(readFileSync(join(s.dataDir, 'setup-code'), 'utf8').trim())
    await page.getByRole('button', { name: 'Continue' }).click()

    await expect(page.getByText(/auth login$/)).toBeVisible()
    await page.getByRole('button', { name: 'I have signed in' }).click()
    await expect(page.getByText(/not signed in yet/)).toBeVisible()
    await shot('welcome-2')
    await expectNoSideScroll(page)
    if (isMobile(info)) await expectTapTargets(page)
    writeFileSync(join(s.agentDir, 'logged-in'), '')
    await page.getByRole('button', { name: 'I have signed in' }).click()
    await expect(page.getByRole('region', { name: 'Claude' }).getByText('✓ Connected')).toBeVisible()
    await page.getByLabel('GitHub token').fill('github_pat_good')
    await page.getByRole('button', { name: 'Connect' }).click()
    await page.getByRole('button', { name: 'Add another account' }).click()
    await page.getByLabel('GitHub token').fill('github_pat_work')
    await shot('welcome-accounts')
    await page.getByRole('button', { name: 'Connect' }).click()
    await expect(page.getByRole('button', { name: 'Remove me-at-work' })).toBeVisible()
    if (isMobile(info)) await expectTapTargets(page)
    await page.getByRole('button', { name: /me\/app/ }).click()
    await expect(page.getByText('✓ app')).toBeVisible()
    await shot('welcome-3')
    await expectNoSideScroll(page)
    await page.getByRole('button', { name: 'Open TigerMilk' }).click()
    await expect(page.getByLabel('Start a discussion')).toBeVisible()

    // Both accounts reach the repository, so its settings offer the choice.
    await page.goto(`${s.url}/repos/1/settings`)
    await page.getByLabel('GitHub account').first().selectOption('me-at-work')
    await page.getByRole('button', { name: 'Save GitHub account' }).click()
    await expect(page.getByText('GitHub account saved')).toBeVisible()
    await shot('settings-account')
    await expectNoSideScroll(page)
    await page.goto(`${s.url}/welcome`)
    await page.getByRole('button', { name: 'Remove me-at-work' }).click()
    await expect(page.getByText('me-at-work')).toBeHidden()

    await page.evaluate(() => localStorage.removeItem('tigermilk.session'))
    await page.goto(`${s.url}/discussions`)
    await expect(page).toHaveURL(/\/login/)
    await shot('login')
    await page.getByLabel('Password').fill('nope')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText('Wrong password.')).toBeVisible()
    await page.getByLabel('Password').fill('long enough')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/discussions$/)
  } finally {
    await s.stop()
    gh.close()
  }
})
