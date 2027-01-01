import type { NuxtConfig } from 'nuxt/schema'
import { describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { isDev, isNitropack, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runs = runsOncePerEnvInMatrix && isDev && !isNitropack

const setTemplate = (name: 'one' | 'two' | 'broken') => fetch(`/__template/${name}`)
const getServer = () => $fetch<string>('/__server', { responseType: 'text' })
const render = () => fetch('/', { headers: { accept: 'text/html' } }).then(async res => res.ok ? (await res.text()).match(/value: \d+/)?.[0] : res.status, () => undefined)

describe.skipIf(!runs).each<[string, NuxtConfig, { isNative: boolean, isNitro: boolean }]>([
  ['Nitro', {}, { isNative: true, isNitro: true }],
  ['the Vite server', { server: { builder: '@nuxt/vite-server' } }, { isNative: true, isNitro: false }],
  ['Nitro when it is disabled', { experimental: { nativeDevRuntime: false } }, { isNative: false, isNitro: true }],
])('loading runtime files with Node on %s', async (_, nuxtConfig, { isNative, isNitro }) => {
  await setupFixture('native-dev-runtime', runs, { nuxtConfig })

  const isTransformed = async (path: string) => {
    const files = JSON.parse(await $fetch<string>('/__transformed', { responseType: 'text' })) as string[]
    return files.some(file => file.includes(path))
  }

  it(`${isNative ? 'does not transform' : 'transforms'} the files of Nuxt`, async () => {
    expect(await $fetch<string>('/')).toContain('value: 0')
    expect(await isTransformed('/app/app.vue')).toBe(true)
    expect(await isTransformed('/nuxt/src/app/nuxt.ts')).toBe(!isNative)
  })

  it('updates a template that the files of Nuxt import', async () => {
    const id = await getServer()
    await setTemplate('one')
    await expect.poll(render, { timeout: 15_000 }).toBe('value: 1')
    await setTemplate('broken')
    await expect.poll(render, { timeout: 15_000 }).toBe(500)
    await setTemplate('two')
    await expect.poll(render, { timeout: 15_000 }).toBe('value: 2')
    expect(await getServer()).toBe(id)
  })

  it.runIf(isNitro)('reads the runtime config of the app in the files of Nuxt', async () => {
    // the session is sealed with a secret derived from `appSecret`
    expect(await $fetch('/api/session')).toEqual({ user: 'daniel' })
  })

  it.runIf(isNitro)(`${isNative ? 'only transforms' : 'transforms'} the files of Nitro${isNative ? ' that can reach a server route' : ''}`, async () => {
    expect(await $fetch<string>('/api/hello')).toBe('hello')
    expect(await isTransformed('/nitro/dist/runtime/internal/app.mjs')).toBe(true)
    expect(await isTransformed('/nitro/dist/runtime/internal/static.mjs')).toBe(!isNative)
  })
})

describe.skipIf(!runs).each<[string, NuxtConfig]>([
  ['Nitro', {}],
  ['the Vite server', { server: { builder: '@nuxt/vite-server' } }],
])('a template that cannot be evaluated when the dev server starts on %s', async (_, nuxtConfig) => {
  await setupFixture('native-dev-runtime', runs, { nuxtConfig, env: { TEMPLATE: 'broken' } })

  it('is evaluated once it is fixed', async () => {
    await expect.poll(render, { timeout: 15_000 }).toBe(500)
    await setTemplate('one')
    await expect.poll(render, { timeout: 30_000 }).toBe('value: 1')
  })
})
