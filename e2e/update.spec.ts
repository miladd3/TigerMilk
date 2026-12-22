// A new version of Factory: the button in the bar, what changed, updating, and a failed update.
import { test, expect } from '@playwright/test'
import { expectNoSideScroll, expectTapTargets, isMobile } from './fixture.ts'

test('update Factory from the page', async ({ page }, info) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Update', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New version of Factory' })
  await expect(dialog.getByText('Review: say why each change was made')).toBeVisible()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)

  await dialog.getByRole('button', { name: /Update now|Try again/ }).click()
  await expect(page.getByRole('dialog', { name: 'Updating Factory' })).toBeVisible()
  await expect(dialog.getByRole('alert')).toContainText('The build failed.')
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()

  await dialog.getByRole('button', { name: 'Later' }).click()
  await expect(dialog).toBeHidden()
})
