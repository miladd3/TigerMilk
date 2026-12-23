// A new version of TigerMilk: the button in the bar, what changed, updating, and a failed update.
import { test, expect } from '@playwright/test'
import { addRepoAndPick, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('update TigerMilk from the page', async ({ page }, info) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Update', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New version of TigerMilk' })
  await expect(dialog.getByText('Review: say why each change was made')).toBeVisible()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)

  await dialog.getByRole('button', { name: /Update now|Try again/ }).click()
  await expect(page.getByRole('dialog', { name: 'Updating TigerMilk' })).toBeVisible()
  await expect(dialog.getByRole('alert')).toContainText('The build failed.')
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()

  await dialog.getByRole('button', { name: 'Later' }).click()
  await expect(dialog).toBeHidden()
})

test('an open app notices a new version, and loads it once it runs, without a refresh', async ({ page }, info) => {
  const none = { version: 'one', canUpdate: true, latest: null, updating: false, error: null, tasksRunning: 0, discussionsRunning: 0 }
  let state: object = none
  await page.route('**/api/update', (route) => route.fulfill({ json: state }))
  const reopen = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')) })
  const button = page.getByRole('button', { name: 'Update', exact: true })
  await addRepoAndPick(page, fixture(info))
  const asked = page.waitForResponse('**/api/update')
  await page.reload()
  await asked
  await expect(button).toBeHidden()

  state = { ...none, latest: { sha: 'two', changes: ['New thing'], url: 'https://github.com' } }
  await reopen()
  await expect(button).toBeVisible()

  // Installed, maybe from another device. Text that is not sent yet is kept until it is.
  await page.evaluate(() => { document.body.dataset.old = 'yes' })
  const box = page.getByLabel('Start a discussion')
  await box.fill('half a thought')
  state = { ...none, version: 'two' }
  await reopen()
  await expect(button).toBeHidden()
  await expect(box).toHaveValue('half a thought')
  await box.fill('')
  await reopen()
  await expect(page.locator('body[data-old]')).toHaveCount(0)
  await expect(box).toBeVisible()
})
