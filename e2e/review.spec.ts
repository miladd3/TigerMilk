// M1: the review UI on the demo shop branch, at desktop size and on a phone with touch.
import { test, expect, type Page } from '@playwright/test'
import { expectNoSideScroll, fixture, isMobile, pointAt } from './fixture.ts'

async function openFiles(page: Page, mobile: boolean) {
  if (mobile) await page.locator('.review-view-mobilebar-files').tap()
}

async function selectFile(page: Page, path: string, mobile: boolean) {
  await openFiles(page, mobile)
  const item = page.locator(`.file-list-item[title="${path}"]`)
  if (!(await item.isVisible())) await page.getByRole('button', { name: /Boring/ }).click()
  await (mobile ? item.tap() : item.click())
  await expect(page.locator('.file-header-path')).toHaveText(path)
}

test('review a branch: important/boring, prompts, change cards, fixes, Ask, flow, approve', async ({ page }, info) => {
  const fx = fixture(info)
  const mobile = isMobile(info)
  await page.goto(`/review?repo=${encodeURIComponent(fx.shop)}&base=main&head=factory/retry-charges&file=src/billing/charge.ts`)

  await expect(page.locator('.review-header-title')).toHaveText(/Retry failed charges/)
  await expect(page.locator('.file-header-path')).toHaveText('src/billing/charge.ts')
  await expect(page.locator('.file-header').getByText('Important')).toBeVisible()
  // The AI overview lands in the header.
  await expect(page.locator('.review-header-overview')).toHaveText(/Retries failed charges/)

  await openFiles(page, mobile)
  const important = page.locator('.file-list-section').first()
  await expect(important.locator('.file-list-item')).toHaveCount(5) // 4 by rule + payment.ts flagged by AI
  await expect(page.locator('.file-list-summary')).toHaveText(/updated \d+ files/)
  if (mobile) await page.locator('.review-view-scrim').click({ position: { x: 380, y: 400 } })

  // What was asked, and what wasn't.
  const prompts = page.locator('.agent-prompts')
  await expect(prompts.locator('.agent-prompts-flag')).toHaveText('2 files not asked for')
  await prompts.locator('.agent-prompts-bar').click()
  await expect(prompts.locator('.agent-prompts-item')).toContainText('Retry a charge when the payment provider is down')
  await expect(prompts.locator('.agent-prompts-reason')).toHaveText([/by hand/, /no prompt asked for that/])
  await prompts.locator('.agent-prompts-bar').click()

  // Why the file changed, and why each change was made: point at it, or tap it.
  await expect(page.locator('.file-why-text')).toContainText('retry a failed charge')
  await expect(page.locator('.file-why-coverage')).toContainText('1 obvious')
  const change = page.locator('.cm-line-added[data-block="B2"]').first()
  await pointAt(page, change, mobile)
  const card = page.locator('.change-card')
  await expect(card.locator('.note-text-title')).toHaveText('Tries a failed charge again')
  await expect(card.locator('.change-card-asked')).toContainText('You asked Claude Code')
  await expectNoSideScroll(page)

  // A fix for the change, from its card.
  await card.getByRole('button', { name: 'Fix this…' }).click()
  const ask = page.locator('.ask-panel')
  await expect(ask.locator('.ask-panel-symbol')).toHaveText('Tries a failed charge again')
  await ask.getByLabel('What should change').fill('Try 5 times')
  await ask.getByRole('button', { name: 'Add fix' }).click()
  await expect(page.locator('.cm-line-note')).toContainText('Try 5 times')
  // A fix for one line, from its number.
  await page.locator('.cm-lineNumbers .cm-gutterElement', { hasText: /^3$/ }).click()
  await expect(ask.locator('.ask-panel-symbol')).toHaveText('Line 3')
  await ask.getByRole('button', { name: 'Back to notes' }).click()
  if (mobile) await page.getByRole('button', { name: /^Notes/ }).tap()
  await ask.getByRole('button', { name: 'Remove fix: Try 5 times' }).click()
  await expect(page.locator('.cm-line-note')).toHaveCount(0)
  if (mobile) await ask.getByRole('button', { name: 'Close notes' }).tap()

  // Ask about the change: the panel opens on it with the input focused.
  if (!mobile) await page.mouse.move(5, 5)
  await pointAt(page, change, mobile)
  await card.getByRole('button', { name: 'Ask about this change' }).click()
  await expect(ask.locator('.ask-panel-kicker')).toHaveText('Ask about this change')
  const input = ask.getByPlaceholder('Ask anything about this change')
  await expect(input).toBeFocused()
  await input.fill('Why only 502, 503 and 504?')
  await input.press('Enter')
  await expect(ask.locator('.ask-panel-answer').first()).toContainText('retries')
  await expectNoSideScroll(page)
  await ask.getByRole('button', { name: 'Back to notes' }).click()
  // On a phone ✕ closes the sheet; notes open from the bar. The answer was saved as a review note.
  if (mobile) await page.getByRole('button', { name: 'Notes 1' }).tap()
  await expect(ask.getByText('Why only 502, 503 and 504?')).toBeInViewport()
  if (mobile) await ask.getByRole('button', { name: 'Close notes' }).tap()

  // Flow lives behind a switch inside the sidebar.
  await openFiles(page, mobile)
  await page.getByRole('tab', { name: /Flow/ }).click()
  await page.getByLabel('Question about how the code runs').fill('What runs when checkout is submitted?')
  await page.getByRole('button', { name: 'Trace' }).click()
  const steps = page.locator('.flow-panel-step')
  await expect(steps).toHaveCount(4)
  await expect(page.locator('.flow-panel-meta')).toHaveText('3 of 4 steps checked against the code')
  await expect(steps.nth(3)).toHaveClass(/flow-panel-step--bad/)
  await steps.nth(1).getByRole('button').click()
  await expect(page.locator('.file-header-path')).toHaveText('src/billing/charge.ts')
  // Choosing a step jumps to the code (and closes the drawer on a phone).
  await openFiles(page, mobile)
  await page.getByRole('tab', { name: /Files/ }).click()
  if (mobile) await page.locator('.review-view-scrim').click({ position: { x: 380, y: 400 } })

  // The notes are for important files; a boring one is explained when asked for. A new file has its key behaviors.
  await selectFile(page, 'src/billing/__tests__/charge.test.ts', mobile)
  await page.getByRole('button', { name: 'Explain changes' }).click()
  await expect(page.locator('.file-why-coverage')).toContainText('explained')
  await selectFile(page, 'src/billing/retry.ts', mobile)
  if (mobile) await page.getByText('What to know about it').tap()
  await expect(page.locator('.file-why-point')).toContainText('Waits longer after each try')

  // Approve is blocked until every important file is marked reviewed.
  const approve = page.getByRole('button', { name: 'Approve' })
  await expect(approve).toBeDisabled()
  for (const path of ['src/auth/session.ts', 'src/billing/charge.ts', 'src/billing/retry.ts', 'src/billing/stripe.ts', 'src/types/payment.ts']) {
    await selectFile(page, path, mobile)
    await page.locator('.file-header-reviewed input').check()
  }
  await expect(page.locator('.review-header-progress')).toHaveText('5 of 5 important files reviewed')
  await approve.click()
  await expect(page.locator('.review-header-decision')).toHaveText('Approved')
  await expectNoSideScroll(page)
})

test('review start page and recent list', async ({ page }, info) => {
  const fx = fixture(info)
  await page.goto('/review/new')
  await page.getByLabel('Repository path').fill(fx.shop)
  await page.getByLabel('Repository path').blur()
  await page.getByLabel('Branch to review').fill('factory/retry-charges')
  await page.getByRole('button', { name: 'Open review' }).click()
  await expect(page.locator('.review-header-title')).toHaveText(/Retry failed charges/)
  await expectNoSideScroll(page)
})
