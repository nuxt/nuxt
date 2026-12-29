import { fileURLToPath } from 'node:url'
import { beforeAll, expect } from 'vitest'
import type { Page } from 'playwright-core'
import { parse, unflatten } from 'devalue'
import { reactive, ref, shallowReactive, shallowRef } from 'vue'
import { createError } from 'h3'
import { buildNuxt, loadNuxt } from '@nuxt/kit'
import type { Nuxt, NuxtConfig } from 'nuxt/schema'
import { getBrowser, setup, url, useTestContext } from '@nuxt/test-utils/e2e'
import type { TestOptions } from '@nuxt/test-utils/e2e'
import { isCI, isWindows } from 'std-env'
import { defu } from 'defu'

import { isDev, serverBuilderConfig } from './matrix'
import { closeInProcessNuxt } from './single-dev-server'

/** Absolute path of `test/fixtures/<name>`. */
export function fixturePath (name: string) {
  return fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
}

/**
 * Build and serve a fixture (by name under `test/fixtures`, or by URL) for the current test file,
 * in dev or built as the matrix project is. Does nothing unless `runs`, so a suite skipped in this
 * project starts no server.
 */
export async function setupFixture (fixture: string | URL, runs: boolean, options: Partial<TestOptions> = {}) {
  if (!runs) {
    return
  }
  await setup({
    rootDir: typeof fixture === 'string' ? fixturePath(fixture) : fileURLToPath(fixture),
    dev: isDev,
    server: true,
    setupTimeout: (isWindows ? 360 : 240) * 1000,
    serverStartTimeout: 240 * 1000,
    ...options,
  })
  beforeAll(() => closeInProcessNuxt(useTestContext()))
}

/**
 * Build `rootDir` in-process with `overrides` on the server builder of the current run, and return
 * the Nuxt instance once it has closed. `beforeBuild` is called with the loaded instance before it builds.
 */
export async function buildInProcess (rootDir: string, overrides: NuxtConfig = {}, beforeBuild?: (nuxt: Nuxt) => void) {
  const nuxt = await loadNuxt({ cwd: rootDir, ready: true, overrides: defu(overrides, serverBuilderConfig) })
  try {
    beforeBuild?.(nuxt)
    await buildNuxt(nuxt)
  } finally {
    await nuxt.close()
  }
  return nuxt
}

export async function renderPage (path = '/', opts?: { retries?: number }) {
  const ctx = useTestContext()
  if (!ctx.options.browser) {
    throw new Error('`renderPage` require `options.browser` to be set')
  }

  const browser = await getBrowser()
  const page = await browser.newPage({})
  const pageErrors: Error[] = []
  const requests: string[] = []
  const consoleLogs: { type: string, text: string }[] = []

  page.on('console', (message) => {
    consoleLogs.push({
      type: message.type(),
      text: message.text(),
    })
  })
  page.on('pageerror', (err) => {
    pageErrors.push(err)
  })
  page.on('request', (req) => {
    try {
      requests.push(req.url().replace(url('/'), '/'))
    } catch {
      // TODO
    }
  })

  if (path) {
    await gotoPath(page, path, opts?.retries, () => {
      pageErrors.length = 0
      requests.length = 0
      consoleLogs.length = 0
    })
  }

  return {
    page,
    pageErrors,
    requests,
    consoleLogs,
  }
}

export async function expectNoClientErrors (path: string) {
  const ctx = useTestContext()
  if (!ctx.options.browser) {
    return
  }

  const { page, pageErrors, consoleLogs } = (await renderPage(path))!

  expect(pageErrors.map(e => e.message)).toEqual([])
  expectNoErrorsOrWarnings(consoleLogs)

  await page.close()
}

function expectNoErrorsOrWarnings (consoleLogs: Array<{ type: string, text: string }>) {
  const consoleLogErrors = consoleLogs.filter(i => i.type === 'error').map(i => i.text)
  const consoleLogWarnings = consoleLogs.filter(i => i.type === 'warning').map(i => i.text)

  expect(consoleLogErrors).toEqual([])
  expect(consoleLogWarnings).toEqual([])
}

const BASE_TIMEOUT = isCI ? (isWindows ? 15_000 : 6_000) : 3_000
export async function gotoPath (page: Page, path: string, retries = 2, onRetry?: () => void) {
  const attempts = Math.max(1, retries)
  if (!isDev) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await page.goto(url(path), { timeout: BASE_TIMEOUT })
        break
      } catch (error) {
        if (attempt >= attempts) {
          throw error
        }
        onRetry?.()
      }
    }
    await page.waitForFunction(path => window.useNuxtApp?.()?._route?.fullPath === path && !window.useNuxtApp?.().isHydrating, path)
    return
  }

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let outdatedOptimizeDep = false
    const onResponse = (res: { status: () => number }) => {
      if (res.status() === 504) {
        outdatedOptimizeDep = true
      }
    }
    page.on('response', onResponse)
    try {
      await page.goto(url(path), { timeout: BASE_TIMEOUT })
      if (outdatedOptimizeDep) {
        throw new Error('Vite returned 504 Outdated Optimize Dep')
      }
      await page.waitForFunction(
        path => window.useNuxtApp?.()?._route?.fullPath === path && !window.useNuxtApp?.().isHydrating,
        path,
        { timeout: attempt < attempts ? BASE_TIMEOUT : 30_000 },
      )
      if (outdatedOptimizeDep) {
        throw new Error('Vite returned 504 Outdated Optimize Dep')
      }
      return
    } catch (error) {
      if (attempt >= attempts) {
        throw error
      }
      onRetry?.()
    } finally {
      page.off('response', onResponse)
    }
  }
}

const revivers = {
  NuxtError: (data: any) => createError(data),
  EmptyShallowRef: (data: any) => shallowRef(JSON.parse(data)),
  EmptyRef: (data: any) => ref(JSON.parse(data)),
  ShallowRef: (data: any) => shallowRef(data),
  ShallowReactive: (data: any) => shallowReactive(data),
  Island: (key: any) => key,
  Ref: (data: any) => ref(data),
  Reactive: (data: any) => reactive(data),
  // test fixture reviver only
  BlinkingText: () => '<revivified-blink>',
}
export function parsePayload (payload: string) {
  return parse(payload || '', revivers)
}
/** Parse the contents of a `_payload.json`. */
export function parsePayloadFile (contents: string) {
  const { buildId, payload } = JSON.parse(contents)
  return { ...unflatten(payload, revivers), buildId }
}
export function parseData (html: string) {
  const regexp = /<script type="application\/json" data-nuxt-data="[^"]+"(?<attrs>[^>]+)>(?<script>.*?)<\/script>/
  const { script, attrs = '' } = html.match(regexp)?.groups || {}
  const _attrs: Record<string, string> = {}
  for (const attr of attrs.matchAll(/( |^)(?<key>[\w-]+)="(?<value>[^"]+)"/g)) {
    _attrs[attr!.groups!.key!] = attr!.groups!.value!
  }
  return {
    script: parsePayload(script || ''),
    attrs: _attrs,
  }
}
