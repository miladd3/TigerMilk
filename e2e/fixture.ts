import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'

export interface Fixture { shop: string; pipe: string; slug: string; talk: { pipe: string; slug: string }; chat: { pipe: string; slug: string } }

export function fixture(info: TestInfo): Fixture {
  const all = JSON.parse(readFileSync(join(import.meta.dirname, '.fixture.json'), 'utf8'))
  return all[info.project.name]
}

export const isMobile = (info: TestInfo) => info.project.name === 'mobile'

/** FRONTEND.md §7: no sideways page scroll. */
export async function expectNoSideScroll(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
}

/** Tap targets at least 36px tall (FRONTEND.md §7), for visible buttons inside a region. */
export async function expectTapTargets(page: Page, selector = 'button:visible, a.base-button:visible') {
  const small = await page.locator(selector).evaluateAll((els) =>
    els.map((e) => ({ text: (e.textContent ?? '').trim().slice(0, 30), h: e.getBoundingClientRect().height })).filter((x) => x.h > 0 && x.h < 35.5))
  expect(small, `tap targets under 36px: ${JSON.stringify(small)}`).toEqual([])
}

export async function addRepoAndPick(page: Page, fx: Pick<Fixture, 'pipe' | 'slug'>) {
  await page.goto('/')
  const repos = await page.request.get('/api/repos').then((r) => r.json())
  let repo = repos.find((r: any) => r.path === fx.pipe)
  if (!repo) {
    repo = await page.request.post('/api/repos', { data: { path: fx.pipe } }).then((r) => r.json())
    await page.request.patch(`/api/repos/${repo.id}`, { data: { github: fx.slug } })
    await page.reload()
  }
  await page.getByLabel('Repository', { exact: true }).selectOption({ label: repo.name })
}

/** Home page: switch to Build, type the prompt and Start; TigerMilk opens the new task. */
export async function createTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'Build', exact: true }).click()
  await page.getByLabel('Describe the task').fill(title)
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks\/\d+$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(title)
}

/** Point at a line of code, or tap it. Playwright may scroll a long line sideways first, and scrolling closes the
 *  card of a change, so the mouse then moves once more, like a hand does. */
export async function pointAt(page: Page, line: Locator, mobile: boolean) {
  if (mobile) return line.tap()
  await line.hover()
  const box = (await line.boundingBox())!
  await page.mouse.move(box.x + 120, box.y + box.height / 2)
}

/**
 * Scroll to something below the spec's page, then click it. A click that has to scroll past that page
 * (an iframe) itself gets lost in Chromium, because the frame is still under the pointer.
 */
export async function scrollAndClick(target: Locator) {
  await target.scrollIntoViewIfNeeded()
  await target.click()
}

export const approveSpec = (page: Page, name = 'Approve spec') => scrollAndClick(page.getByRole('button', { name }))
