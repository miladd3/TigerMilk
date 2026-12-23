// The spec at its gate: the page the agent wrote, sealed; questions about it; a new draft and going back.
import { test, expect } from '@playwright/test'
import { addRepoAndPick, approveSpec, createTask, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('read the page, ask about it, change it, go back', async ({ page, context }, info) => {
  const shot = async (name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS_DIR ?? 'test-results/shots'}/${info.project.name}-${name}.png`, fullPage: true })
  }
  await addRepoAndPick(page, fixture(info).talk)
  await createTask(page, `Retry failed charges ${info.project.name}`)

  // The page is shown whole, without its own script.
  const inside = page.frameLocator('.html-card > iframe')
  await expect(inside.getByRole('heading', { name: 'A failed charge tries again by itself' })).toBeVisible()
  await expect(inside.getByRole('img', { name: 'Charge, provider, paid' })).toBeVisible()
  await expect.poll(() => page.locator('.html-card > iframe').evaluate((f) => f.getBoundingClientRect().height)).toBeGreaterThan(350)
  await expect(inside.getByText('the agent script ran')).toHaveCount(0)
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page, 'main button:visible, .html-card-action:visible')
  await shot('spec-1')

  await page.getByRole('button', { name: 'Full screen' }).click()
  const dialog = page.getByRole('dialog')
  await expect(page.frameLocator('.html-card-frame--full').getByRole('heading', { level: 1 })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).click()
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'New tab' }).first().click()])
  await expect(tab.getByRole('heading', { level: 1 })).toHaveText('A failed charge tries again by itself')
  await expect(tab.getByText('the agent script ran')).toHaveCount(0)
  await tab.close()

  // Ask: an answer, and the spec stays as it is.
  const box = page.getByLabel('Message about the spec')
  await box.fill('How long does it wait?')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(page.getByText(/up to 3 times/).last()).toBeVisible()
  await expect(box).toHaveValue('')
  await expect(page.getByRole('combobox', { name: 'Draft' })).toHaveCount(0)
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page, 'main button:visible')
  await shot('spec-2-asked')

  // A hand edit leaves the page behind, and says so.
  await page.getByRole('textbox', { name: 'Criterion 1' }).fill('Retries 3 times')
  await expect(page.getByText(/You edited the goal or the checklist/)).toBeVisible()

  // Change: a new draft, with the old one still there.
  await page.getByRole('radio', { name: 'Change the spec' }).click()
  await box.fill('Show what happens when all three fail')
  await page.getByRole('button', { name: 'New draft' }).click()
  await expect(inside.getByText(/Draft two/)).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('You asked: “Show what happens when all three fail”')).toBeVisible()
  await expect(page.getByText(/You edited the goal or the checklist/)).toHaveCount(0)
  await shot('spec-3-draft')
  await page.getByRole('combobox', { name: 'Draft' }).selectOption('1')
  await expect(inside.getByText(/Draft two/)).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Criterion 1' })).toHaveValue('Retries 3 times')
  await page.getByRole('combobox', { name: 'Draft' }).selectOption('2')
  await expect(inside.getByText(/Draft two/)).toBeVisible()

  // Approved: the page and the questions stay on the spec card.
  await approveSpec(page)
  await page.locator('.task-thread-spec > summary').click()
  await expect(page.locator('.task-thread-spec').getByText('How long does it wait?')).toBeVisible()
  await expect(inside.getByText(/Draft two/)).toBeVisible()
  await expectNoSideScroll(page)
  await shot('spec-4-approved')
})
