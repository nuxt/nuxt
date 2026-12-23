import type { Page } from '@playwright/test'
import { isNitropack } from '../matrix'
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

test.describe.configure({ mode: 'serial' })

test.use({
  nuxt: {
    rootDir: fixtureDir('csp'),
  },
})

test.describe('built-in CSP', () => {
  test('enforces strict SSR nonce CSP, stamps valid tags only, attaches SRI, and hydrates cleanly', async ({ fetch, page, goto, isDev }) => {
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

    if (!isDev) {
      expect(html).toMatch(/<script[^>]*src="[^"]+"[^>]*crossorigin[^>]*integrity="sha384-[A-Za-z0-9+/=]+"/)
    }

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

  test('emits hash-based SSG meta CSP with inline and SRI hashes and hydrates cleanly', async ({ fetch, page, goto, isDev }) => {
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
    expect(metaPolicy).toContain('\'sha384-')
    expect(metaPolicy).not.toContain('nonce-')
    expect(metaPolicy).not.toContain('frame-ancestors')
    expect(metaPolicy).not.toContain('report-uri')
    expect(metaPolicy).not.toContain('sandbox')

    expect(html).toMatch(/<script[^>]*src="[^"]+"[^>]*integrity="sha384-[A-Za-z0-9+/=]+"/)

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

  test('supports reportOnly mode on SSR and skips enforcing meta on prerendered pages', async ({ fetch, page, goto, isDev }) => {
    const res = await fetch('/report-only')
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('content-security-policy-report-only')).toContain('default-src \'self\'')

    await installViolationTracker(page)
    await goto('/report-only')

    await page.click('#increment')
    expect(await page.locator('#count').textContent()).toBe('1')
    expect(await getViolations(page)).toEqual([])
    expect(page).toHaveNoErrorsOrWarnings()

    if (!isDev) {
      const staticHtml = await (await fetch('/report-only-static')).text()
      expect(staticHtml).not.toContain('http-equiv="Content-Security-Policy"')
    }
  })

  test('supports per-route CSP overrides and disabling via routeRules', async ({ fetch, page }) => {
    const embedRes = await fetch('/embed')
    const embedCsp = embedRes.headers.get('content-security-policy')
    expect(embedCsp).toContain('frame-ancestors \'self\' https://partner.example')
    expect(embedCsp).toContain('img-src \'self\' https://parent.example')

    const nestedRes = await fetch('/embed/nested')
    const nestedCsp = nestedRes.headers.get('content-security-policy')
    expect(nestedCsp).toContain('frame-ancestors \'self\' https://partner.example')
    expect(nestedCsp).toContain('img-src \'self\' https://child.example')
    expect(nestedCsp).not.toContain('https://parent.example')

    const encodedRes = await fetch('/embed%2Fnested')
    const encodedCsp = encodedRes.headers.get('content-security-policy')
    expect(encodedCsp).toContain('frame-ancestors \'self\' https://partner.example')

    if (!isNitropack) {
      const getNoCspRes = await fetch('/get-no-csp')
      expect(getNoCspRes.headers.get('content-security-policy')).toBeNull()
      const postGetNoCspRes = await page.request.post('/get-no-csp', { headers: { accept: 'text/html' } })
      expect(postGetNoCspRes.headers()['content-security-policy']).toContain('frame-ancestors \'none\'')
    }

    const noCspRes = await fetch('/no-csp')
    expect(noCspRes.headers.get('content-security-policy')).toBeNull()
    expect(noCspRes.headers.get('content-security-policy-report-only')).toBeNull()

    const streamedNoCspRes = await fetch('/streaming-no-csp')
    expect(streamedNoCspRes.headers.get('content-security-policy')).toBeNull()
    const streamedNoCspHtml = await streamedNoCspRes.text()
    expect(streamedNoCspHtml).toContain('window.__unhead__')
    expect(streamedNoCspHtml).not.toContain('integrity=')
    expect(streamedNoCspHtml).not.toContain('nonce=')
  })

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
