// The board: tasks in the stage they are in, live, with what each waits for.
import { test, expect } from '@playwright/test'
import { addRepoAndPick, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('board: a backlog task starts, moves by itself, and a question stays in Build', async ({ page }, info) => {
  await addRepoAndPick(page, fixture(info))
  const repoId = Number(await page.getByLabel('Repository', { exact: true }).inputValue())
  const title = `Board task [fake:question] ${info.project.name}`
  const task = await page.request.post('/api/tasks', { data: { repoId, title } }).then((r) => r.json())
  await page.getByRole('link', { name: 'Board', exact: true }).click()
  await expect(page).toHaveURL(/\/board$/)

  await page.getByRole('button', { name: `Start ${title}` }).click()
  const card = (stage: string) => page.getByRole('region', { name: stage }).getByRole('link', { name: title })
  await expect(card('Spec')).toContainText('Approve spec')
  await page.request.post(`/api/tasks/${task.id}/spec`, { data: { decision: 'approved' } })
  await expect(card('Build')).toContainText('Should refunds also be retried?', { timeout: 20_000 })
  await expect(card('Build')).toContainText('Answer')
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page, 'main button:visible, main select:visible, .app-bar-link:visible')
  if (process.env.SHOTS) {
    await page.screenshot({ path: `test-results/shots/${info.project.name}-board.png`, fullPage: true })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: `test-results/shots/${info.project.name}-board-dark.png`, fullPage: true })
  }

  await card('Build').click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`))
})
