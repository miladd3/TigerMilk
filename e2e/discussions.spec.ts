// Discussions in the browser: talk, the HTML card, a pull request and a task from the talk.
import { test, expect } from '@playwright/test'
import { addRepoAndPick, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('talk, see a page, open a pull request, merge', async ({ page, context }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  await page.getByRole('link', { name: 'Discussions' }).click()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)
  await page.getByLabel('Repository').selectOption({ label: `chat-${info.project.name}` })
  await page.getByLabel('Start a discussion').fill('Show the waits as a page')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page).toHaveURL(/\/discussions\/\d+$/)

  // The page is in the chat, sealed off, and as tall as its content.
  const card = page.locator('.html-card')
  const inside = page.frameLocator('.html-card > iframe')
  await expect(inside.getByText('Three tries, 7 seconds.')).toBeVisible()
  await expect(inside.locator('#sealed')).toHaveText('sealed')
  expect(await card.locator('iframe').getAttribute('sandbox')).not.toContain('allow-same-origin')
  const height = () => card.locator('iframe').evaluate((f) => f.getBoundingClientRect().height)
  await expect.poll(async () => { const h = await height(); return h !== 180 && h > 100 && h < 260 }).toBe(true)
  await inside.getByRole('button', { name: 'More' }).click()
  await expect.poll(height).toBeGreaterThan(380)
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)

  // Full screen, closed with Escape from inside the page too.
  await card.getByRole('button', { name: 'Full screen' }).click()
  const dialog = page.getByRole('dialog', { name: 'Retry timeline' })
  await expect(dialog).toBeVisible()
  await page.frameLocator('.html-card-frame--full').getByRole('button', { name: 'More' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  // New tab: the same page, still sealed.
  const [tab] = await Promise.all([context.waitForEvent('page'), card.getByRole('link', { name: 'New tab' }).click()])
  await expect(tab.locator('#sealed')).toHaveText('sealed')
  await tab.close()

  // Nothing changed yet, so there is nothing to open.
  await expect(page.getByRole('button', { name: 'Open PR' })).toBeDisabled()
  await page.getByLabel('Message the agent').fill('Now fix it')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Fixed in')).toBeVisible()
  await page.getByRole('button', { name: 'Open PR' }).click()
  const form = page.getByRole('form', { name: 'Open a pull request' })
  await expect(form.getByLabel('Title')).toHaveValue('Retry failed charges')
  if (isMobile(info)) await expectTapTargets(page)
  await form.getByRole('button', { name: 'Open PR' }).click()
  await expect(page.getByText('Checks passed')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Merge' })).toBeDisabled()

  // The review leads back here.
  await page.getByRole('link', { name: 'Open review' }).click()
  await page.locator('.file-header-reviewed input').check()
  await page.getByRole('button', { name: 'Approve' }).click()
  await expect(page).toHaveURL(/\/discussions\/\d+$/)
  await page.getByRole('button', { name: 'Merge' }).click()
  await expect(page.getByText(/^Merged PR #\d+$/)).toBeVisible()
})

test('stop, redirect, make a task, delete', async ({ page }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  await page.goto('/discussions')
  await page.getByLabel('Start a discussion').fill('Look around [fake:slow]')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByText('Let me look at')).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('You stopped the agent')).toBeVisible()
  await expect(page.getByText('Let me look at')).toBeVisible()
  await page.getByLabel('Message the agent').fill('How do retries work?')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Yes, that works too.')).toBeVisible()

  const here = page.url()
  await page.getByRole('button', { name: 'Make a task' }).click()
  await expect(page.getByLabel('Title')).toHaveValue('Retry failed charges')
  await page.getByRole('button', { name: 'Start task' }).click()
  await expect(page).toHaveURL(/\/tasks\/\d+$/)
  await page.goto(here)
  await expect(page.getByRole('link', { name: /Task #\d+ Retry failed charges/ })).toBeVisible()
  await page.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Yes' }).click()
  await expect(page).toHaveURL(/\/discussions$/)
  await expect(page.getByText('Look around [fake:slow]')).toHaveCount(0)
})
