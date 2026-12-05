import { describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { isDev, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runs = isDev && runsOncePerEnvInMatrix

await setupFixture('build-assets-dir-collision', runs)

describe.skipIf(!runs)('dev server with a `buildAssetsDir` named like a source directory (#24035)', () => {
  it('renders without crashing on SSR', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('data-testid="hello"')
    expect(html).toContain('hello world')
  })

  it('responds with a 404 for a missing asset under the build assets dir when `buildAssetsDir` has no slashes', async () => {
    const res = await fetch('/abc/missing.js')
    expect(res.status).toBe(404)
  })
})
