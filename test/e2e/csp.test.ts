import type { Page } from '@playwright/test'
import { expect, fixtureDir, test } from './test-utils'

interface RecordedViolation {
  effectiveDirective: string
  blockedURI: string
  violatedDirective: string
}

async function installViolationTracker (page: Page) {
  await page.addInitScript(() => {
    const violations: Array<{ effectiveDirective: string, blockedURI: string, violatedDirective: string }> = []
    ;(window as any).__cspViolations = violations
    document.addEventListener('securitypolicyviolation', (e) => {
      violations.push({
        effectiveDirective: e.effectiveDirective,
        blockedURI: e.blockedURI,
        violatedDirective: e.violatedDirective,
      })
    })
  })
}

function getViolations (page: Page): Promise<RecordedViolation[]> {
  return page.evaluate(() => (window as any).__cspViolations || [])
}

function countServerHeadScripts (page: Page): Promise<number> {
  return page.evaluate(() => Array.from(document.scripts).filter(script => script.textContent?.includes('__serverHeadRuns')).length)
}

test.describe.configure({ mode: 'serial' })

test.use({
  nuxt: {
    rootDir: fixtureDir('csp'),
  },
})

test.describe('built-in CSP', () => {
  test('enforces strict SSR nonce CSP, stamps valid tags only, and hydrates cleanly', async ({ fetch, page, goto }) => {
    const res1 = await fetch('/')
    const res2 = await fetch('/')
    const csp1 = res1.headers.get('content-security-policy')
    const csp2 = res2.headers.get('content-security-policy')

    expect(csp1).toBeTruthy()
    expect(csp2).toBeTruthy()
    expect(csp1).toContain('default-src \'self\'')
    expect(csp1).toContain('base-uri \'none\'')
    expect(csp1).toContain('object-src \'none\'')
    expect(csp1).toMatch(/script-src 'strict-dynamic'[^;]*'nonce-/)
    expect(csp1).toMatch(/style-src 'self'[^;]*'nonce-/)

    const nonce1 = csp1!.match(/'nonce-([^']+)'/)?.[1]
    const nonce2 = csp2!.match(/'nonce-([^']+)'/)?.[1]
    expect(nonce1).toBeTruthy()
    expect(nonce2).toBeTruthy()
    expect(nonce1).not.toBe(nonce2)

    const html = await res1.text()
    expect(html).toContain(`<meta property="csp-nonce" nonce="${nonce1}">`)
    expect(html).toContain(`<style nonce="${nonce1}">.csp-styled`)
    expect(html).toContain(`<script nonce="${nonce1}">window.__headScriptRan`)
    expect(html).toContain('<link rel="canonical" href="https://example.com/">')
    expect(html).toMatch(/<script type="application\/json"[^>]*id="__NUXT_DATA__"[^>]*>/)
    expect(html).not.toMatch(/<script[^>]*id="__NUXT_DATA__"[^>]*nonce=/)
    expect(html).not.toMatch(/<script[^>]*nonce=[^>]*id="__NUXT_DATA__"/)
    expect(html).not.toMatch(/<script type="application\/ld\+json"[^>]*nonce=/)

    await installViolationTracker(page)
    await goto('/')

    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()
    expect(await page.evaluate(() => (window as any).__headScriptRan)).toBe(true)
    expect(await page.locator('#nonce-present').textContent()).toBe('true')
    expect(await page.locator('h1').evaluate(el => getComputedStyle(el).color)).toBe('rgb(0, 128, 0)')

    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
  })

  test('blocks untrusted un-nonced scripts injected into html.body', async ({ fetch, page, goto }) => {
    const html = await (await fetch('/untrusted')).text()
    expect(html).toContain('<script>window.__untrustedRan = true</script>')

    await installViolationTracker(page)
    await goto('/untrusted')

    expect(await page.evaluate(() => (window as any).__untrustedRan)).toBeUndefined()
    const violations = await getViolations(page)
    expect(violations.some(v => v.effectiveDirective.startsWith('script-src'))).toBe(true)
  })

  test('supports Streaming SSR with nonces and hydrates cleanly with zero violations', async ({ fetch, page, goto }) => {
    const res = await fetch('/streaming')
    const csp = res.headers.get('content-security-policy')
    expect(csp).toBeTruthy()
    expect(csp).toMatch(/script-src 'strict-dynamic'[^;]*'nonce-/)

    const nonce = csp!.match(/'nonce-([^']+)'/)?.[1]
    expect(nonce).toBeTruthy()

    const html = await res.text()
    expect(html).toContain('window.__unhead__')
    expect(html).toContain('window.__unhead__.push(')
    const streamingScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
      .filter(([, , content]) => content!.includes('window.__unhead__'))
    expect(streamingScripts.length).toBeGreaterThanOrEqual(2)
    for (const [, attrs] of streamingScripts) {
      expect(attrs).toContain(`nonce="${nonce}"`)
    }

    await installViolationTracker(page)
    await goto('/streaming')

    await page.locator('#async-block').waitFor()
    expect(await page.locator('#nonce-present').textContent()).toBe('true')
    expect(await page.locator('#async-block').evaluate(el => getComputedStyle(el).color)).toBe('rgb(16, 128, 64)')

    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()
  })

  test('emits hash-based SSG meta CSP and hydrates cleanly', async ({ fetch, page, goto, isDev }) => {
    test.skip(isDev, 'prerendering only runs in production builds')

    const res = await fetch('/static')
    const html = await res.text()

    const charsetIdx = html.indexOf('<meta charset=')
    const metaMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)
    expect(charsetIdx).toBeGreaterThan(-1)
    expect(metaMatch).toBeTruthy()
    expect(html.indexOf(metaMatch![0])).toBeGreaterThan(charsetIdx)

    const metaPolicy = metaMatch![1]!
    expect(metaPolicy).toContain('\'sha256-')
    expect(metaPolicy).not.toContain('nonce-')
    expect(metaPolicy).not.toContain('frame-ancestors')
    expect(metaPolicy).not.toContain('report-uri')
    expect(metaPolicy).not.toContain('sandbox')

    await installViolationTracker(page)
    await goto('/static')

    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()
    expect(await page.evaluate(() => (window as any).__staticHeadScriptRan)).toBe(true)
    expect(await page.locator('h1').evaluate(el => getComputedStyle(el).color)).toBe('rgb(0, 0, 255)')

    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
  })

  test('uses hash-based CSP without a static nonce on cached SSR routes', async ({ fetch, page, goto, isDev }) => {
    test.skip(isDev, 'route rule caching only runs in production builds')

    const res = await fetch('/cached')
    const csp = res.headers.get('content-security-policy')
    expect(csp).toBeTruthy()
    expect(csp).not.toContain('nonce-')
    expect(csp).toContain('\'sha256-')

    await installViolationTracker(page)
    await goto('/cached')

    expect(await page.locator('#nonce-present').textContent()).toBe('false')
    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()
  })

  for (const path of ['/cdn', '/cdn-page']) {
    test(`does not send a nonce that a CDN could store from ${path}`, async ({ fetch, page, goto, isDev }) => {
      const res = await fetch(path)
      expect(res.headers.get('content-security-policy')).toContain('\'sha256-')
      expect(res.headers.get('content-security-policy')! + await res.text()).not.toContain('nonce')

      test.skip(isDev, 'the dev client adds tags that only a nonce could allow')
      await installViolationTracker(page)
      await goto(path)
      if (path === '/cdn-page') {
        await expect(page.locator('.cdn-page-head')).toHaveCSS('color', 'rgb(0, 128, 128)')
      }
      expect(await getViolations(page)).toEqual([])
    })
  }

  test('lets a route rule or a `render:html` hook change the policy of a route', async ({ fetch }) => {
    const getPolicy = async (path: string) => (await fetch(path)).headers.get('content-security-policy')

    expect(await getPolicy('/embed')).toBe('frame-ancestors https://partner.example')
    expect(await getPolicy('/client-nav')).toMatch(/frame-ancestors https:\/\/partner\.example; script-src 'strict-dynamic'[^;]*'nonce-/)
    expect(await getPolicy('/untrusted?no-csp')).toBeNull()
  })

  for (const [path, status] of [['/does-not-exist', 404], ['/?fail', 500], ['/cached-missing', 404]] as const) {
    test(`renders the error page of ${path} without violations`, async ({ page, goto, isDev }) => {
      test.skip(isDev && path.startsWith('/cached'), 'the dev error overlay needs a nonce')

      await installViolationTracker(page)
      const res = await goto(path)
      expect(res!.status()).toBe(status)
      expect(res!.headers()['content-security-policy']).toMatch(/'(?:nonce|sha256)-/)
      expect(await page.locator('#error-page').textContent()).toContain(String(status))
      expect(await getViolations(page)).toEqual([])
    })
  }

  test('propagates nonces across client-side navigation, dynamic chunks, and client useHead tags', async ({ page, goto }) => {
    await installViolationTracker(page)
    await goto('/')

    await page.click('#nav-client')
    await page.waitForURL(url => url.pathname === '/client-nav')
    await page.locator('#nav-heading').waitFor()

    expect(await page.locator('#nav-heading').evaluate(el => getComputedStyle(el).color)).toBe('rgb(128, 0, 128)')
    expect(await page.locator('#nav-heading').evaluate(el => getComputedStyle(el).letterSpacing)).toBe('1px')
    expect(await page.evaluate(() => (window as any).__navScriptRan)).toBe(true)

    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()
  })

  for (const from of ['/static', '/cached']) {
    test(`applies styles added after navigating from ${from}`, async ({ page, goto, isDev }) => {
      test.skip(isDev, 'prerendering and route rule caching only run in production builds')

      await installViolationTracker(page)
      await goto(from)
      await page.click('#nav-late')
      await page.locator('#island').waitFor()

      const styleOf = (selector: string, property: 'color' | 'letterSpacing') => page.locator(selector).evaluate((el, property) => getComputedStyle(el)[property], property)
      await expect.poll(() => styleOf('#island', 'color')).toBe('rgb(1, 2, 3)')
      await expect.poll(() => styleOf('#late', 'color')).toBe('rgb(4, 5, 6)')
      expect(await styleOf('#late', 'letterSpacing')).toBe('normal')

      await page.click('#recolor')
      await expect.poll(() => styleOf('#late', 'color')).toBe('rgb(7, 8, 9)')

      await page.click('#back')
      await page.locator('#nav-late').waitFor()
      await expect.poll(() => page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0)
      expect(await getViolations(page)).toEqual([])
    })
  }

  for (const path of ['/', '/streaming', '/spa', '/static', '/cached']) {
    test(`runs a head script added by a module with \`mode: 'server'\` once on ${path}`, async ({ page, goto, isDev }) => {
      test.skip(isDev && (path === '/static' || path === '/cached'), 'prerendering and route rule caching only run in production builds')

      await installViolationTracker(page)
      await goto(path)

      expect(await page.evaluate(() => (window as any).__serverHeadRuns)).toBe(1)
      expect(await countServerHeadScripts(page)).toBe(1)
      expect(await getViolations(page)).toEqual([])
    })
  }

  test('keeps a head script added with `mode: \'server\'` across client-side navigation', async ({ page, goto }) => {
    await installViolationTracker(page)
    await goto('/')
    await page.click('#nav-client')
    await page.locator('#nav-heading').waitFor()

    expect(await page.evaluate(() => (window as any).__serverHeadRuns)).toBe(1)
    expect(await countServerHeadScripts(page)).toBe(1)
    expect(await getViolations(page)).toEqual([])
  })

  test('authorizes static spaLoadingTemplate inline styles and scripts on ssr: false routes', async ({ fetch, page, goto }) => {
    const res = await fetch('/spa')
    const csp = res.headers.get('content-security-policy')
    expect(csp).toBeTruthy()
    expect(csp).toContain('\'sha256-')

    await installViolationTracker(page)
    await goto('/spa')
    await page.locator('#spa-heading').waitFor()

    expect(await page.evaluate(() => (window as any).__spaLoaderRan)).toBe(true)
    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()
  })
})
