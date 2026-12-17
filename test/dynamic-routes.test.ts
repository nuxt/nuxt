import { describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

await setupFixture('dynamic-routes', runsOncePerEnvInMatrix)

describe.skipIf(!runsOncePerEnvInMatrix)('dynamic routes', () => {
  it('renders a route added by a plugin', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('dynamic-routes-index')
    expect(html).toContain('<a href="/runtime/42"')
    expect(await $fetch<string>('/runtime/42')).toContain('dynamic-routes-runtime-42')
  })

  it('renders the error page for paths no route matches', async () => {
    const response = await fetch('/no/such/page')
    expect(response.status).toBe(404)
    expect(await response.text()).toContain('Page not found: /no/such/page')
  })
})
