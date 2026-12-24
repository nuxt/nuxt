import { describe, expect, it } from 'vitest'
import { $fetch, createPage, fetch, url } from '@nuxt/test-utils/e2e'

import { isDev, runsOncePerEnvInMatrix } from './matrix'
import { renderPage, setupFixture } from './utils'

const shouldRun = runsOncePerEnvInMatrix

await setupFixture('experimental-router', shouldRun, { browser: true })

describe.skipIf(!shouldRun)('router', () => {
  it('renders pages, params and links on the server', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('experimental-router-index')
    expect(html).toContain('href="/users/42"')
    expect(html).toContain('href="/users/a%20b?tab=info"')
    expect(html).toContain('href="/parent"')

    const user = await $fetch<string>('/users/a%20b?tab=info')
    expect(user).toContain('experimental-router-user-a b')
    expect(user).toContain('tracked-by-middleware')
  })

  it('applies the route fields declared with `definePage`', async () => {
    for (const path of ['/hello', '/hi']) {
      const html = await $fetch<string>(path)
      expect(html).toContain('welcome-page')
      expect(html).toContain('<p id="name">welcome</p>')
      expect(html).toContain('<p id="title">Welcome</p>')
    }
    expect(await $fetch<string>('/users/42')).toContain('<p id="section">users</p>')
  })

  it('passes params as props and parses them with `definePage`', async () => {
    expect(await $fetch<string>('/props/abcd')).toContain('props-4')
  })

  it('parses query params declared with `definePage`', async () => {
    expect(await $fetch<string>('/search?q=abcd')).toContain('query-4')
  })

  it('parses params with the custom param parsers of `app/params`', async () => {
    // 2026-12-15 is a Tuesday
    expect(await $fetch<string>('/days/2026-12-15')).toContain('day-2')
    // the parser rejects the param, so the catch-all page matches
    expect(await $fetch<string>('/days/tomorrow')).toContain('catch-all:days/tomorrow')
  })

  it('does not match a trailing slash by default', async () => {
    // the catch-all page matches instead
    expect(await $fetch<string>('/users/42/')).toContain('catch-all:users/42/')
  })

  it('parses every query value into an array', async () => {
    const html = await $fetch<string>('/users/1?tab=info')
    expect(html).toMatch(/<p id="query">\s*\[\s*&quot;info&quot;\s*\]\s*<\/p>/)
  })

  it('renders nested and catch-all pages', async () => {
    const parent = await $fetch<string>('/parent')
    expect(parent).toContain('parent-layout')
    expect(parent).toContain('parent-index')
    expect(await $fetch<string>('/parent/child')).toContain('parent-child')
    expect(await $fetch<string>('/a/b/c')).toContain('catch-all:a/b/c')
  })

  it('redirects from `definePageMeta`', async () => {
    const response = await fetch('/old', { redirect: 'manual' })
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/parent/child')
  })

  it('refuses to change the route table at runtime', async () => {
    const html = await $fetch<string>('/add-route')
    expect(html).toMatch(/e2014|route table is compiled at build time/i)
    expect(html).not.toContain('>added<')
  })

  it('keeps in-component guards off the shared route records', async () => {
    for (let i = 0; i < 3; i++) {
      expect(await $fetch<string>('/guards')).toContain('shared-record-guards:0')
    }
  })

  it.skipIf(isDev)('hydrates a prerendered page that the host serves with a trailing slash', async () => {
    const page = await createPage()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => message.type() === 'error' && errors.push(message.text()))
    await page.goto(url('/parent/?a=1#hash'))
    await page.waitForFunction(() => window.useNuxtApp?.() && !window.useNuxtApp!().isHydrating)

    expect(await page.textContent('body')).toContain('parent-index')
    const { pathname, search, hash } = new URL(page.url())
    expect(pathname + search + hash).toBe('/parent?a=1#hash')
    expect(errors).toEqual([])
    await page.close()
  })

  it('navigates on the client', async () => {
    const { page, pageErrors } = await renderPage('/')

    await page.click('#user')
    await page.waitForFunction(() => document.querySelector('h1')?.textContent?.includes('user-42'))
    expect(await page.textContent('#middleware')).toContain('tracked-by-middleware')

    await page.goBack()
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'experimental-router-index')

    await page.click('#named')
    await page.waitForFunction(() => document.querySelector('h1')?.textContent?.includes('user-a b'))
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe('/users/a%20b?tab=info')
    expect(await page.textContent('#query')).toContain('info')

    await page.goBack()
    await page.click('#router-link')
    await page.waitForFunction(() => document.body.textContent?.includes('parent-index'))

    expect(pageErrors).toEqual([])
    await page.close()
  })
})
