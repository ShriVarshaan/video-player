/// <reference lib="dom" />
/// <reference path="../../src/preload/index.d.ts" />
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { devices, expect, test, webkit, type Browser, type BrowserContext, type ElectronApplication, type Page } from '@playwright/test'
import { enableStreaming, launchApp, quitApp, wallTitles } from './pages'

// Subtitles from the phone's title page: OpenSubtitles (fixture mode) through the PC.
const MATRIX = 'The.Matrix.1999.1080p.BluRay.x264'
const SHOTS = resolve('test-results', 'phone')
let dir: string
let userData: string
let app: ElectronApplication
let win: Page
let browser: Browser
let phone: BrowserContext

test.beforeAll(async () => {
  browser = await webkit.launch()
})
test.afterAll(async () => {
  await browser.close()
})

// A library of its own, so downloads never land in the shared fixture library.
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vp-e2e-phonesubs-'))
  for (const ext of ['mkv', 'en.srt']) copyFileSync(resolve('tests', 'fixtures', 'library', `${MATRIX}.${ext}`), join(dir, `${MATRIX}.${ext}`))
  ;({ app, win, userData } = await launchApp(dir, undefined, { VP_STREAM_PORT: '0' }))
  await expect.poll(() => wallTitles(win), { timeout: 30_000 }).toContain('The Matrix')
  phone = await browser.newContext({ ...devices['iPhone 15'] })
})

test.afterEach(async () => {
  await phone.close()
  await quitApp(app)
  rmSync(userData, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
})

const local = (url: string) => url.replace(/^http:\/\/[^/:]+/, 'http://127.0.0.1')

async function openMatrix(): Promise<Page> {
  const { pairUrl } = await enableStreaming(win)
  const page = await phone.newPage()
  await page.goto(local(pairUrl))
  await expect(page.locator('[data-testid="wall-tile"]:not([hidden])').first()).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Search' }).tap()
  await page.getByRole('searchbox', { name: 'Search' }).fill('matrix')
  await page.getByTestId('phone-search').getByRole('button', { name: 'The Matrix' }).tap()
  await expect(page.getByTestId('phone-title').getByRole('heading', { name: 'The Matrix' })).toBeVisible()
  return page
}

test('without an account on the PC, the sheet says to add one', async () => {
  const page = await openMatrix()
  await page.getByRole('button', { name: 'Subtitles…' }).tap()
  await expect(page.getByTestId('subtitle-sheet')).toContainText('Add your OpenSubtitles account in Settings')
})

test('searching from the phone and downloading saves the file next to the film', async () => {
  await win.evaluate(() => window.api.subtitles.setAccount({ apiKey: 'k', username: 'u', password: 'p' }))
  const page = await openMatrix()
  await page.getByRole('button', { name: 'Subtitles…' }).tap()
  const sheet = page.getByTestId('subtitle-sheet')
  await expect(sheet.getByRole('combobox', { name: 'Language' })).toHaveValue('eng')
  const results = sheet.getByRole('listitem')
  await expect(results).toHaveCount(3)
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, 'subtitles.png') })

  await results.first().getByRole('button').tap()
  await expect(sheet.getByRole('status')).toContainText('Saved on your PC')
  // The user's own file is untouched; the download sits beside it.
  expect(readFileSync(join(dir, `${MATRIX}.en.srt`), 'utf8')).toContain('-->')
  await expect.poll(() => existsSync(join(dir, `${MATRIX}.en.2.srt`))).toBe(true)

  await sheet.getByRole('combobox', { name: 'Language' }).selectOption('fre')
  await expect(results).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Done' }).tap()
  await expect(sheet).toHaveCount(0)
})
