// The task as a conversation: edit and lock the spec, steer a running agent, ask for fixes in the review,
// continue from a merged task, and try the branch in the preview. Desktop and phone.
import { test, expect, type Page } from '@playwright/test'
import { addRepoAndPick, approveSpec, createTask, expectNoSideScroll, expectTapTargets, fixture, isMobile, scrollAndClick } from './fixture.ts'

async function waitForReview(page: Page) {
  const open = page.getByRole('link', { name: 'Open review' })
  await expect(open).toBeVisible({ timeout: 40_000 })
  return open
}

test('edit the spec, steer the build, send fixes, continue', async ({ page }, info) => {
  const fx = fixture(info)
  const mobile = isMobile(info)
  await addRepoAndPick(page, fx.talk)
  await createTask(page, `Talk to it [fake:slow] [fake:notes] ${info.project.name}`)

  // #4: the spec is editable at its gate; lock the test file.
  await scrollAndClick(page.getByRole('radiogroup', { name: 'How to treat src/billing/feature.test.ts' }).getByRole('radio', { name: "Don't touch" }))
  await expect(page.locator('.spec-editor-count')).toContainText('1 edit')
  await expectNoSideScroll(page)
  if (mobile) await expectTapTargets(page, '.spec-editor button:visible')
  await approveSpec(page, 'Approve with your edits')

  // #1: type while the agent works; it stops, reads it, and goes on in the same session.
  const box = page.getByLabel('Message the agent')
  await expect(box).toHaveAttribute('placeholder', /Steer the build/, { timeout: 15_000 })
  // Before its first words the agent has no session yet: it would start over instead of going on.
  await expect(page.getByText('Reading the code before changing it.').first()).toBeVisible()
  await box.fill('Keep helper pure, no logging')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByText('Sent to the agent while it worked')).toBeVisible()
  await expect(page.getByText('Picking up where I stopped, with your feedback.').first()).toBeVisible({ timeout: 20_000 })

  // The lock held: the agent never wrote the test file.
  const open = await waitForReview(page)
  await expect(page.locator('.task-side-block').first()).toContainText('src/billing/feature.ts')
  await expect(page.locator('.task-side-block').first()).not.toContainText('feature.test.ts')
  await expectNoSideScroll(page)

  // #6: a fix on a line; Approve waits until it is sent.
  await open.click()
  await expect(page.locator('.file-header-path')).toHaveText('src/billing/feature.ts')
  await page.locator('.cm-lineNumbers .cm-gutterElement', { hasText: /^2$/ }).click()
  await page.getByLabel('What should change').fill('Guard against negative n')
  await page.getByRole('button', { name: 'Add fix' }).click()
  await expect(page.locator('.cm-line-note')).toContainText('Guard against negative n')
  await expect(page.getByRole('button', { name: 'Request changes (1)' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled()
  await expectNoSideScroll(page)
  if (mobile) await page.getByRole('button', { name: /^Notes/ }).click()
  await page.getByRole('button', { name: 'Send 1 fix to the agent' }).click()
  await expect(page).toHaveURL(/\/tasks\/\d+$/)
  await expect(page.getByText(/Guard against negative n/).first()).toBeVisible()

  // Second round: approve, merge (fake GitHub), then continue from the leftovers.
  await (await waitForReview(page)).click()
  await page.locator('.file-header-reviewed input').check()
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks\/\d+$/)
  await page.getByRole('button', { name: 'Merge', exact: true }).click({ timeout: 20_000 })

  // #7: start the next task from what the review left over.
  await expect(page.getByRole('heading', { name: 'What next?' })).toBeVisible()
  const parentUrl = page.url()
  await page.getByLabel(/helper\(n\) is not checked for negative n/).check()
  await page.getByRole('button', { name: 'Fix 1 note' }).click()
  await expect(page).not.toHaveURL(parentUrl)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('helper(n) is not checked for negative n')
  await expect(page.getByRole('link', { name: /Follow-up to #\d+/ })).toBeVisible()
  await expectNoSideScroll(page)
})

test('preview: the task branch next to the base branch', async ({ page }, info) => {
  const fx = fixture(info)
  await addRepoAndPick(page, fx.talk)
  await createTask(page, `Preview it ${info.project.name}`)
  await approveSpec(page)
  await waitForReview(page)

  // #5: the running app for the branch, started by preview.command.
  await page.getByRole('link', { name: 'Preview', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks\/\d+\/preview$/)
  const task = page.frameLocator('iframe[title="This task preview"]')
  await expect(task.getByRole('heading', { name: 'Billing files' })).toBeVisible({ timeout: 30_000 })
  await expect(task.getByText('feature.ts', { exact: true })).toBeVisible()

  await page.getByLabel(/Compare with/).check()
  const base = page.frameLocator('iframe[title="Base branch preview"]')
  await expect(base.getByRole('heading', { name: 'Billing files' })).toBeVisible({ timeout: 30_000 })
  await expect(base.getByText('charge.ts', { exact: true })).toBeVisible()
  await expect(base.getByText('feature.ts', { exact: true })).toHaveCount(0)
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page, '.preview-view-bar button:visible')
})
