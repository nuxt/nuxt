import type { Page } from '@playwright/test'
import { expect, fixtureDir, test } from './test-utils'

test.use({
  nuxt: {
    rootDir: fixtureDir('route-chunk-hints'),
  },
})

interface PreloadHint { rel: string, as?: string, file: string }

const ASSETS_PATH = '/_nuxt/'

// the HTTP cache is turned off, so that a file fetched a second time is requested a second time
async function trackChunkRequests (page: Page) {
  const client = await page.context().newCDPSession(page)
  await client.send('Network.setCacheDisabled', { cacheDisabled: true })
  const requests: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith(ASSETS_PATH) && /\.(?:js|css)$/.test(pathname)) {
      requests.push(pathname.slice(ASSETS_PATH.length))
    }
  })
  return requests
}

async function readHints (page: Page, layout: string) {
  const url = await page.evaluate(() => JSON.parse(document.querySelector('script[data-nuxt-preload]')!.textContent!).url as string)
  const hints = await page.request.get(url).then(response => response.json()) as { files: PreloadHint[], layouts: Record<string, number[]>, pages: Record<string, number[]> }
  const files = (indices: number[]) => indices.map(index => hints.files[index]!)
  return { layout: files(hints.layouts[layout]!), pages: files([...new Set(Object.values(hints.pages).flat())]) }
}

function readEffects (page: Page) {
  return page.evaluate(() => {
    const style = getComputedStyle(document.body)
    return {
      evaluated: performance.getEntriesByName('evaluated:layout').concat(performance.getEntriesByName('evaluated:page')).map(mark => mark.name),
      layoutStyles: style.caretColor === 'rgb(1, 2, 3)',
      pageStyles: style.accentColor === 'rgb(4, 5, 6)',
    }
  })
}

function fetchedFiles (page: Page) {
  return page.evaluate(assetsPath => performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name).pathname)
    .filter(pathname => pathname.startsWith(assetsPath))
    .map(pathname => pathname.slice(assetsPath.length)), ASSETS_PATH)
}

function countRequests (requests: string[], files: string[]) {
  return Object.fromEntries(files.map(file => [file, requests.filter(request => request === file).length]))
}

/** Fail the hint of a stylesheet of `/other`, which every build fetches with `rel="preload"`. */
async function failPreload (page: Page) {
  const fetched = await fetchedFiles(page)
  const hints = await readHints(page, 'alt')
  const failing = [...hints.layout, ...hints.pages].find(hint => !fetched.includes(hint.file) && hint.file.endsWith('.css'))!.file
  await page.route(`**${ASSETS_PATH}${failing}`, route => route.abort('connectionreset'), { times: 1 })
  // the `error` event of a link does not bubble, but it can be captured
  const failed = page.evaluate(() => new Promise<void>((resolve) => {
    document.addEventListener('error', event => event.target instanceof HTMLLinkElement && resolve(), true)
  }))
  await page.hover('#other')
  await failed
}

function markDocument (page: Page) {
  return page.evaluate(() => { performance.mark('document') })
}

function isMarkedDocument (page: Page) {
  return page.evaluate(() => performance.getEntriesByName('document').length > 0)
}

function settle (page: Page) {
  return page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)))
}

test.describe('route chunk hints', () => {
  test('fetches the layout and page of a prefetched link once, without running them', async ({ page, goto }) => {
    const requests = await trackChunkRequests(page)
    await goto('/')

    const hints = await readHints(page, 'alt')
    const before = new Set(requests)
    const wanted = [...hints.layout, ...hints.pages].map(hint => hint.file).filter(file => !before.has(file))
    expect(wanted.some(file => file.endsWith('.js'))).toBe(true)
    expect(wanted.some(file => file.endsWith('.css'))).toBe(true)

    await page.hover('#other')
    await expect.poll(() => fetchedFiles(page)).toEqual(expect.arrayContaining(wanted))

    expect(await readEffects(page)).toEqual({ evaluated: [], layoutStyles: false, pageStyles: false })

    await page.click('#other')
    await expect(page.locator('#alt-layout #other-page')).toHaveText('Other page')

    const effects = await readEffects(page)
    expect(effects.evaluated).toEqual(['evaluated:layout', 'evaluated:page'])
    expect(effects).toMatchObject({ layoutStyles: true, pageStyles: true })
    expect(countRequests(requests, wanted)).toEqual(Object.fromEntries(wanted.map(file => [file, 1])))
  })

  for (const extension of ['js', 'css']) {
    test(`renders a destination after the hint of a .${extension} file failed`, async ({ page, goto }) => {
      const requests = await trackChunkRequests(page)
      await goto('/')

      const hints = await readHints(page, 'alt')
      const before = new Set(requests)
      const hint = [...hints.layout, ...hints.pages].find(hint => !before.has(hint.file) && hint.file.endsWith(`.${extension}`))!
      const failing = hint.file
      await page.route(`**${ASSETS_PATH}${failing}`, route => route.abort('connectionreset'), { times: 1 })
      await page.evaluate(() => performance.mark('document'))

      const failed = page.waitForEvent('requestfailed', request => request.url().endsWith(failing))
      await page.hover('#other')
      await failed
      if (hint.rel === 'modulepreload') {
        await expect(page.locator(`link[href$="${failing}"]`)).toHaveCount(0)
      }

      await page.click('#other')
      await expect(page.locator('#alt-layout #other-page')).toHaveText('Other page')
      expect(await readEffects(page)).toMatchObject({ layoutStyles: true, pageStyles: true })

      const sameDocument = await page.evaluate(() => performance.getEntriesByName('document').length > 0)
      expect(sameDocument).toBe(hint.rel === 'modulepreload')
      if (sameDocument) {
        expect(countRequests(requests, [failing])).toEqual({ [failing]: 2 })
      }
    })
  }

  test('navigates within the page after a preload failed', async ({ page, goto }) => {
    await goto('/')
    await markDocument(page)
    await failPreload(page)

    await page.evaluate(() => (window as any).useNuxtApp().$router.push('/#anchor'))
    await expect(page).toHaveURL(/\/#anchor$/)
    await settle(page)
    await expect(page).toHaveURL(/\/#anchor$/)
    expect(await isMarkedDocument(page)).toBe(true)

    await page.click('#other')
    await expect(page.locator('#alt-layout #other-page')).toHaveText('Other page')
    expect(await readEffects(page)).toMatchObject({ layoutStyles: true, pageStyles: true })
    expect(await isMarkedDocument(page)).toBe(false)
  })

  test('navigates while the stylesheet preload of the destination is pending', async ({ page, goto }) => {
    const requests = await trackChunkRequests(page)
    await goto('/')

    const hints = await readHints(page, 'alt')
    const before = new Set(requests)
    const css = [...hints.layout, ...hints.pages].find(hint => !before.has(hint.file) && hint.file.endsWith('.css'))!.file

    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route(`**${ASSETS_PATH}${css}`, async (route) => {
      await gate
      await route.continue()
    })
    try {
      const started = page.waitForRequest(request => new URL(request.url()).pathname === `${ASSETS_PATH}${css}`)
      await page.hover('#other')
      await started

      await page.evaluate(() => { void (window as any).useNuxtApp().$router.push('/other') })
      await expect(page.locator(`link[rel="stylesheet"][href$="${css}"]`)).toHaveCount(1)
      await expect(page.locator('#alt-layout #other-page')).toHaveCount(0)

      release()
      await expect(page.locator('#alt-layout #other-page')).toHaveText('Other page')
      expect(await readEffects(page)).toMatchObject({ layoutStyles: true, pageStyles: true })
      expect(countRequests(requests, [css])).toEqual({ [css]: 1 })
    } finally {
      release()
    }
  })

  test('reloads for a navigation already waiting on a layout whose hint failed', async ({ page, goto }) => {
    await goto('/')
    await markDocument(page)

    const hints = await readHints(page, 'alt')
    const layout = hints.layout.find(hint => hint.file.endsWith('.css'))!.file

    let fail!: () => void
    const failing = new Promise<void>((resolve) => { fail = resolve })
    await page.route(`**${ASSETS_PATH}${layout}`, async (route) => {
      await failing
      await route.abort('connectionreset')
    }, { times: 1 })

    const requested = page.waitForRequest(request => new URL(request.url()).pathname === `${ASSETS_PATH}${layout}`)
    await page.hover('#other')
    await requested

    await page.evaluate(() => { void (window as any).useNuxtApp().$router.push('/other') })
    await expect(page.locator(`link[rel="stylesheet"][href$="${layout}"]`)).toHaveCount(1)
    fail()

    await expect(page.locator('#alt-layout #other-page')).toHaveText('Other page')
    expect(await isMarkedDocument(page)).toBe(false)
  })

  test('goes back in the history after a preload failed', async ({ page, goto }) => {
    await goto('/#anchor')
    await page.evaluate(() => (window as any).useNuxtApp().$router.push('/again'))
    await expect(page).toHaveURL(/\/again$/)
    await markDocument(page)
    await failPreload(page)

    await Promise.all([page.waitForEvent('load'), page.goBack()])
    await expect(page.locator('#other')).toBeVisible()
    await settle(page)
    expect(new URL(page.url()).pathname).toBe('/')
    expect(new URL(page.url()).hash).toBe('#anchor')
    expect(await isMarkedDocument(page)).toBe(false)

    await page.goForward()
    await expect(page).toHaveURL(/\/again$/)
    await page.goBack()
    expect(new URL(page.url()).pathname).toBe('/')
  })
})
