// Discussions in the browser: talk, the HTML card, a pull request and a task from the talk.
import { test, expect } from '@playwright/test'
import { addRepoAndPick, expectNoSideScroll, expectTapTargets, fixture, isMobile } from './fixture.ts'

test('talk, see a page, open a pull request, merge', async ({ page, context }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  await expect(page.getByRole('link', { name: 'Discussions' })).toHaveCount(0)
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)
  await page.getByLabel('Repository').selectOption({ label: `chat-${info.project.name}` })
  await page.getByLabel('Start a discussion').fill('Show the waits as a page')
  await page.getByRole('button', { name: 'Send' }).click()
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
  await expect(page.getByRole('button', { name: 'Open PR' })).toHaveCount(0)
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

test('a website is zoomed out in its card, and works like in a browser', async ({ page }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  await page.goto('/discussions')
  await page.getByLabel('Repository').selectOption({ label: `chat-${info.project.name}` })
  await page.getByLabel('Start a discussion').fill('Make a website')
  await page.getByRole('button', { name: 'Start', exact: true }).click()

  const frame = page.locator('.html-card > iframe')
  const inside = page.frameLocator('.html-card > iframe')
  await expect(inside.getByText('2 cups')).toBeVisible()
  const root = inside.locator('html')
  await expect.poll(() => root.evaluate(() => innerWidth >= 1280)).toBe(!isMobile(info))
  await expect.poll(() => root.evaluate(() => document.querySelector('.hero')!.getBoundingClientRect().height === innerHeight)).toBe(true)
  expect(await inside.locator('body').evaluate((b) => getComputedStyle(b).padding)).toBe('0px')
  expect(await inside.locator('.hero').evaluate((h) => getComputedStyle(h).fontSize)).toBe('32px')
  // It fills the card and nothing sticks out, or is left empty, below it.
  const card = (await page.locator('.html-card').boundingBox())!
  const box = (await frame.boundingBox())!
  expect(Math.abs(card.width - box.width)).toBeLessThan(4)
  expect(Math.abs(card.y + card.height - box.y - box.height)).toBeLessThan(4)
  expect(box.height).toBeLessThan(910)
  await expectNoSideScroll(page)
  if (process.env.SITE_SHOT) await page.screenshot({ path: `${process.env.SITE_SHOT}-${info.project.name}.png` })
  await frame.hover()
  if (!isMobile(info)) {
    await page.mouse.wheel(0, 400)
    await expect.poll(() => root.evaluate(() => scrollY)).toBeGreaterThan(100)
  }
})

test('subagents show what they do', async ({ page }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  await page.goto('/discussions')
  await page.getByLabel('Repository').selectOption({ label: `chat-${info.project.name}` })
  await page.getByLabel('Start a discussion').fill('Use subagents to look into retries [fake:slow]')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const subagents = page.getByRole('list', { name: 'Subagents' })
  await expect(subagents.getByText('Grep retry').first()).toBeVisible()
  await expect(subagents.locator('summary')).toHaveCount(2)
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)

  await subagents.getByText('Find the retry code').click()
  await expect(subagents.locator('summary').first()).toContainText('Done', { timeout: 10_000 })
  await expect(subagents.locator('summary').last()).toContainText('Failed')
  await expect(subagents.getByText('It is in src/billing/retry.ts:5.')).toBeVisible()
  await expectNoSideScroll(page)
})

test('Codex asks with buttons', async ({ page }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  await page.goto('/discussions')
  await page.getByLabel('Repository').selectOption({ label: `chat-${info.project.name}` })
  await page.getByLabel('Model', { exact: true }).selectOption('codex gpt-x')
  await page.getByLabel('Start a discussion').fill('Ask me two things')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const card = page.getByRole('region', { name: 'Question' })
  await card.getByRole('button', { name: 'Short' }).click()
  await card.getByRole('button', { name: 'Timeout' }).click()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)
  await card.getByRole('button', { name: 'Answer' }).click()
  await expect(page.getByText('Which errors count: Timeout')).toBeVisible()
  await expect(card.getByRole('button', { name: 'Short' })).toBeDisabled()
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

  // A picked model stays, and the reply says what it took.
  await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Opus 5.5' })
  await page.getByLabel('Effort').selectOption('low')
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('claude opus')
  await expect(page.getByText(/^Worked for \d+s · 150 tokens · /)).toBeVisible()
  await expect(page.getByText('4% context')).toBeVisible()

  // An image, removed and attached again.
  const png = { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }
  await page.getByLabel('Attach images').setInputFiles(png)
  await page.getByRole('button', { name: 'Remove image 1' }).click()
  await page.getByLabel('Attach images').setInputFiles(png)
  await expect(page.getByRole('button', { name: 'Remove image 1' })).toBeVisible()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)

  // Asked in words, the agent writes the task; nothing starts before you say so.
  await page.getByLabel('Message the agent').fill('Make a task to cap the wait')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('1 image attached')).toBeVisible()
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('claude opus')
  await page.getByRole('button', { name: 'Edit and start' }).click()
  await expect(page.getByLabel('Title')).toHaveValue('Cap the retry wait')
  await expect(page.getByLabel('Description')).toHaveValue('Never wait more than 8 s.')
  await page.getByRole('button', { name: 'Cancel' }).click()

  // A question with one answer is one click; several are sent together.
  const say = async (text: string) => { await page.getByLabel('Message the agent').fill(text); await page.getByRole('button', { name: 'Send' }).click() }
  await say('Ask me first')
  await page.getByRole('button', { name: /^Short/ }).click()
  await expect(page.getByRole('button', { name: /^Short/ })).toBeDisabled()
  await expect(page.getByRole('listitem').filter({ hasText: /^Short$/ })).toBeVisible()
  await say('Ask me two things')
  const card = page.getByRole('region', { name: 'Question' }).last()
  await expect(card.getByRole('button', { name: 'Answer' })).toBeDisabled()
  for (const o of [/^Long/, /^502/, /^Timeout/]) await card.getByRole('button', { name: o }).click()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)
  if (process.env.ASK_SHOT) await page.screenshot({ path: `${process.env.ASK_SHOT}-${info.project.name}.png` })
  await card.getByRole('button', { name: 'Answer' }).click()
  await expect(page.getByText('Wait: Long Errors: 502, Timeout')).toBeVisible()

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

  // The next discussion starts with the last pick, also after a visit to another page.
  await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Haiku 4.5' })
  await page.getByRole('link', { name: 'Home', exact: true }).last().click()
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('claude haiku')
  await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Opus 5.5' })
  await page.getByLabel('Effort').selectOption('high')
  await page.reload()
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('claude opus')
  await expect(page.getByLabel('Effort')).toHaveValue('high')
  await expect(page.getByText('Look around [fake:slow]')).toHaveCount(0)
})

test('Home: Build keeps the text, Needs you and Show all', async ({ page }, info) => {
  await addRepoAndPick(page, fixture(info).chat)
  const repo = (await page.request.get('/api/repos').then((r) => r.json())).find((r: any) => r.path === fixture(info).chat.pipe)
  const box = page.getByRole('textbox')
  await box.fill('half a thought')
  await page.getByLabel('Attach images').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') })
  await page.getByRole('button', { name: 'Build', exact: true }).click()
  await expect(box).toHaveValue('half a thought')
  await expect(page.getByLabel('Model', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Attach images')).toHaveCount(0)
  await expect(page.getByText("Tasks can't take images.")).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Add to backlog' })).toBeDisabled()
  await expectNoSideScroll(page)
  if (isMobile(info)) await expectTapTargets(page)
  await page.getByRole('button', { name: 'Discuss', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Remove image 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Remove image 1' }).click()

  await page.getByRole('button', { name: 'Build', exact: true }).click()
  await box.fill(`Later ${info.project.name}`)
  await page.getByRole('button', { name: 'Add to backlog' }).click()
  await expect(box).toHaveValue('')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('link', { name: /in backlog/ })).toHaveAttribute('href', '/board')

  // A question waits under the box, once; answering takes it out without a reload.
  const start = (text: string) => page.request.post('/api/discussions', { data: { repoId: repo.id, text } }).then((r) => r.json())
  const asked = await start(`Ask me first ${info.project.name}`)
  const needs = page.getByRole('region', { name: /Needs you/ })
  const row = page.getByRole('link', { name: new RegExp(`Ask me first ${info.project.name}`) })
  await expect(needs.getByRole('link', { name: new RegExp(`Ask me first ${info.project.name}.*Answer`) })).toBeVisible()
  await expect(row).toHaveCount(1)
  await page.request.post(`/api/discussions/${asked.id}/messages`, { data: { text: 'Short' } })
  await expect(needs.getByRole('link', { name: new RegExp(`Ask me first ${info.project.name}`) })).toHaveCount(0)

  for (let i = 0; i < 9; i++) await start(`Hello ${i}`)
  await expect(page.getByRole('region', { name: 'Recent discussions' }).getByRole('link')).toHaveCount(8)
  await expectNoSideScroll(page)
  await page.getByRole('link', { name: 'Show all' }).click()
  await expect(page).toHaveURL(/\/discussions$/)
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toHaveCount(0)
})
