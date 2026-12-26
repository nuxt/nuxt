import type { NuxtConfig } from 'nuxt/schema'
import { describe, expect, it } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'

import { isDev, isNitropack, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runs = runsOncePerEnvInMatrix && isDev && !isNitropack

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
    expect(await $fetch<string>('/')).toContain('native-dev-runtime')
    expect(await isTransformed('/app/app.vue')).toBe(true)
    expect(await isTransformed('/nuxt/src/app/nuxt.ts')).toBe(!isNative)
  })

  it.runIf(isNitro)(`${isNative ? 'only transforms' : 'transforms'} the files of Nitro${isNative ? ' that can reach a server route' : ''}`, async () => {
    expect(await $fetch<string>('/api/hello')).toBe('hello')
    expect(await isTransformed('/nitro/dist/runtime/internal/app.mjs')).toBe(true)
    expect(await isTransformed('/nitro/dist/runtime/internal/static.mjs')).toBe(!isNative)
  })
})
