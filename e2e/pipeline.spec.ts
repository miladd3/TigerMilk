// M2 + M3 through the UI: home prompt → spec gate → implement → verify → review → PR → merge, plus limit pause and a question.
import { test, expect } from '@playwright/test'
import { addRepoAndPick, approveSpec, createTask, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('task from prompt to merged PR', async ({ page }, info) => {
  const fx = fixture(info)
  await addRepoAndPick(page, fx)
  await expectNoSideScroll(page)
  await createTask(page, `Add billing feature ${info.project.name}`)

  // Gate 1: spec with touch map.
  await expect(page.getByRole('button', { name: 'Approve spec' })).toBeVisible()
  await expect(page.getByText('src/billing/feature.ts', { exact: true }).first()).toBeVisible()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page, 'main button:visible')
  await approveSpec(page)

  // Implement + verify run by themselves; then gate 2.
  const open = page.getByRole('link', { name: 'Open review' })
  await expect(open).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('passed: test -f src/billing/feature.ts').first()).toBeVisible()
  await open.click()
  await expect(page.locator('.file-header-path')).toHaveText('src/billing/feature.ts')
  await page.locator('.file-header-reviewed input').check()
  await page.getByRole('button', { name: 'Approve' }).click()

  // Back on the task: PR opened on (fake) GitHub, gate 3.
  await expect(page).toHaveURL(/\/tasks\/\d+/)
  await expect(page.getByRole('link', { name: /PR #|#\d+/ }).first()).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Merge', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'What next?' })).toBeVisible()
  await expectNoSideScroll(page)
})

test('plan limit pause is shown, then the run resumes by itself', async ({ page }, info) => {
  const fx = fixture(info)
  await addRepoAndPick(page, fx)
  await createTask(page, `Limited [fake:limit] ${info.project.name}`)
  await approveSpec(page)
  await expect(page.getByText(/Paused for the plan limit until/)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.usage-meter-paused')).toBeVisible()
  await expectNoSideScroll(page)
  await expect(page.getByRole('link', { name: 'Open review' })).toBeVisible({ timeout: 30_000 })
})

test('agent question: blocked, answered, continues', async ({ page }, info) => {
  const fx = fixture(info)
  await addRepoAndPick(page, fx)
  await createTask(page, `Ask first [fake:question] ${info.project.name}`)
  await approveSpec(page)
  await expect(page.getByText('Should refunds also be retried?').first()).toBeVisible({ timeout: 20_000 })
  await page.getByLabel('Message the agent').fill('No, only charges.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByText('No, only charges.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open review' })).toBeVisible({ timeout: 30_000 })
})
