// M3: tigermilk.yaml editable from the UI (as YAML), at both sizes.
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expectNoSideScroll, fixture } from './fixture.ts'

test('edit tigermilk.yaml', async ({ page }, info) => {
  const fx = fixture(info)
  const repo = await page.request.post('/api/repos', { data: { path: fx.shop } }).then((r) => r.json())
  await page.goto(`/repos/${repo.id}/settings`)
  const yaml = page.getByRole('textbox', { name: 'YAML' })
  await expect(yaml).toHaveValue(/^version: 1/)
  await expectNoSideScroll(page)

  await yaml.fill(`${await yaml.inputValue()}limits: { max_parallel_runs: 3 }\n`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(page.getByText('Changed, not committed')).toBeVisible()
  const text = readFileSync(join(fx.shop, 'tigermilk.yaml'), 'utf8')
  expect(text).toMatch(/max_parallel_runs: 3/)
  expect(text).toMatch(/# AI may raise a boring file to important/)

  await yaml.fill('gates:\n  code_review: sometimes\n')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/gates.code_review/).first()).toBeVisible()
  expect(readFileSync(join(fx.shop, 'tigermilk.yaml'), 'utf8')).toMatch(/max_parallel_runs: 3/)
  await expectNoSideScroll(page)
})
