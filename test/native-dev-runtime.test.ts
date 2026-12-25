import type { NuxtConfig } from 'nuxt/schema'
import { describe, expect, it } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'

import { isDev, isNitropack, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runs = runsOncePerEnvInMatrix && isDev && !isNitropack

describe.skipIf(!runs).each<[string, NuxtConfig, boolean]>([
  ['Nitro', {}, true],
  ['the Vite server', { server: { builder: '@nuxt/vite-server' } }, true],
  ['Nitro when it is disabled', { experimental: { nativeDevRuntime: false } }, false],
])('loading runtime files with Node on %s', async (_, nuxtConfig, isNative) => {
  await setupFixture('native-dev-runtime', runs, { nuxtConfig })

  it(`${isNative ? 'evaluates' : 'does not evaluate'} the files of Nuxt outside of Vite`, async () => {
    expect(await $fetch<string>('/')).toContain(`native: ${isNative}`)
  })
})
