/// <reference lib="dom" />
/// <reference path="../../src/preload/index.d.ts" />
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { devices, expect, test, webkit, type Browser, type BrowserContext, type ElectronApplication, type Page } from '@playwright/test'
import { enableStreaming, goTo, keyOf, launchApp, quitApp, wallTitles } from './pages'

// Stream to your phone (milestone 11): the PC app turns streaming on, and an iPhone
// (WebKit with an iPhone viewport and touch) pairs and browses. Real HLS playback can't
// run in WebKit on Windows, so the playlist and segments are fetched directly.
const LIBRARY = resolve('tests', 'fixtures', 'library')
const SHOTS = resolve('test-results', 'phone')
const UNPAIRED = 'Pair this phone from Cinewall'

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

test.beforeEach(async () => {
  ;({ app, win, userData } = await launchApp(LIBRARY, undefined, { VP_STREAM_PORT: '0' }))
  await expect.poll(() => wallTitles(win), { timeout: 30_000 }).toContain('The Matrix')
  phone = await browser.newContext({ ...devices['iPhone 15'] })
})

test.afterEach(async () => {
  await phone.close()
  await quitApp(app)
  rmSync(userData, { recursive: true, force: true })
})

// The phone reaches the PC at 127.0.0.1 here: same server, no firewall prompt.
const local = (url: string) => url.replace(/^http:\/\/[^/:]+/, 'http://127.0.0.1')

async function paired(page: Page, pairUrl: string) {
  await page.goto(local(pairUrl))
  await expect(page).toHaveURL(/\/\?d=[\w-]{43}$/)
  await expect(page.locator('[data-testid="wall-tile"]:not([hidden])').first()).toBeVisible({ timeout: 15_000 })
}

// Taps the first poster fully on screen, away from the corner buttons and the Resume button.
async function tapTile(page: Page): Promise<string> {
  const hit = await page.evaluate(() => {
    for (const t of document.querySelectorAll<HTMLElement>('[data-testid="wall-tile"]:not([hidden])')) {
      const r = t.getBoundingClientRect()
      if (r.left > 8 && r.top > 80 && r.right < innerWidth - 8 && r.bottom < innerHeight - 180) return { x: r.left + r.width / 2, y: r.top + r.height / 2, title: t.dataset.title! }
    }
    return null
  })
  if (!hit) throw new Error('no poster fully on screen')
  await page.touchscreen.tap(hit.x, hit.y)
  return hit.title
}

test('streaming is off until turned on; an unpaired phone is refused', async () => {
  const before = await win.evaluate(() => window.api.stream.status({}))
  expect(before).toMatchObject({ enabled: false, pairUrl: null })
  const { pairUrl } = await enableStreaming(win)
  const page = await phone.newPage()
  const origin = new URL(local(pairUrl)).origin
  await page.goto(origin + '/')
  await expect(page.getByText(UNPAIRED)).toBeVisible()
  const api = await page.request.get(origin + '/api/wall')
  expect(api.status()).toBe(401)
  await expect(win.getByRole('img', { name: 'Pairing QR code' })).toBeVisible()
})

test('pairing shows the wall; a title opens; Play starts a session and saves progress', async () => {
  test.setTimeout(150_000)
  mkdirSync(SHOTS, { recursive: true })
  const { pairUrl } = await enableStreaming(win)
  const page = await phone.newPage()
  await paired(page, pairUrl)
  await page.screenshot({ path: join(SHOTS, 'home.png') })

  const title = await tapTile(page)
  const card = page.getByTestId('info-card')
  await expect(card).toContainText(title)
  await page.screenshot({ path: join(SHOTS, 'card.png') })
  await card.tap()
  const titlePage = page.getByTestId('phone-title')
  await expect(titlePage.getByRole('heading', { name: title })).toBeVisible()
  await page.screenshot({ path: join(SHOTS, 'title.png') })

  const played = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/play')
  await titlePage.getByRole('button', { name: /Play|Continue/ }).first().tap()
  const res = await (await played).json()
  expect(res).toMatchObject({ ok: true })
  expect(res.src).toMatch(/^\/media\/[\w-]{22}\/(master\.m3u8|file)$/)

  // What the iPhone's player would fetch.
  const fetched = await page.evaluate(async (src: string) => {
    const status = async (u: string) => (await fetch(u)).status
    if (src.endsWith('/file')) return [await status(src)]
    const dir = src.slice(0, src.lastIndexOf('/'))
    const master = await (await fetch(src)).text()
    const index = await (await fetch(`${dir}/index.m3u8`)).text()
    return [master.includes('index.m3u8') ? 200 : 0, index.includes('#EXTINF') ? 200 : 0, await status(`${dir}/init.mp4`), await status(`${dir}/seg0.m4s`)]
  }, res.src)
  expect(fetched.every((s) => s === 200)).toBe(true)

  await page.evaluate((id: string) => fetch('/api/progress', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id, positionS: 7 }) }), res.sessionId)
  const key = await keyOf(win, title)
  await expect
    .poll(async () => (await win.evaluate((k) => window.api.library.getTitle({ key: k }), key))?.remainingS ?? null)
    .not.toBeNull()

  // Back home, the Resume button offers it.
  await page.getByTestId('phone-player').getByRole('button', { name: 'Done' }).tap()
  await titlePage.getByRole('button', { name: 'Back' }).tap()
  await expect(page.getByTestId('phone-resume')).toContainText(title)
  await page.screenshot({ path: join(SHOTS, 'resume.png') })

  await page.getByRole('button', { name: 'Search' }).tap()
  await page.getByRole('searchbox', { name: 'Search' }).fill('matrix')
  await expect(page.getByTestId('phone-search').getByRole('button', { name: 'The Matrix' })).toBeVisible()
  await page.screenshot({ path: join(SHOTS, 'search.png') })
})

test('Forget cuts the phone off', async () => {
  const { pairUrl } = await enableStreaming(win)
  const page = await phone.newPage()
  await paired(page, pairUrl)
  await win.getByRole('button', { name: 'Forget' }).click()
  await page.reload()
  await expect(page.getByText(UNPAIRED)).toBeVisible()
})

test('closing the window with streaming on keeps the app in the tray', async () => {
  const { pairUrl } = await enableStreaming(win)
  const page = await phone.newPage()
  await paired(page, pairUrl)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('overlay.html'))?.close())
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('overlay.html'))?.isVisible()))
    .toBe(false)
  const wall = await page.request.get(new URL(page.url()).origin + '/api/wall')
  expect(wall.status()).toBe(200)
})

test('with streaming off, closing the window still quits', async () => {
  const closed = app.waitForEvent('close', { timeout: 15_000 })
  await goTo(win, 'Settings')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('overlay.html'))?.close())
  await closed
})
