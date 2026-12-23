import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { $fetch, useTestContext } from '@nuxt/test-utils/e2e'

import { isDev, isWebpack, projectSuffix, runsOncePerEnvInMatrix } from './matrix'
import { copyFixture, editFixture } from './fixture-copy'
import { setupFixture } from './utils'

const runs = isDev && !isWebpack && runsOncePerEnvInMatrix

const fixtureURL = runs
  ? copyFixture('spa-only', `dev-route-rules-template-${projectSuffix}`)
  : new URL('./fixtures/spa-only/', import.meta.url)

await setupFixture(fixtureURL, runs)

describe.skipIf(!runs)('dev route rules template', () => {
  const fixture = editFixture(fileURLToPath(fixtureURL))

  afterEach(() => fixture.restore())

  it('keeps its contents when a page edit regenerates the app', async () => {
    const template = () => useTestContext().nuxt?.vfs['#build/route-rules.mjs']

    const generated = template()
    expect(generated).toContain('hasRedirects')
    expect(generated).not.toContain('_payload.json')

    fixture.replace('app/pages/index.vue', 'Server-rendered index', 'Server-rendered index, edited')
    await expect.poll(() => $fetch<string>('/'), { timeout: 20_000 }).toContain('Server-rendered index, edited')

    expect(template()).toBe(generated)
  })
})
