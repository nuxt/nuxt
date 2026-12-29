import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'

import { isDev, isWebpack, projectSuffix, runsOncePerEnvInMatrix } from './matrix'
import { copyFixture, editFixture } from './fixture-copy'
import { probeDevServer } from './dev-server-probe'
import { setupFixture } from './utils'

const runs = isDev && !isWebpack && runsOncePerEnvInMatrix

const fixtureURL = runs
  ? copyFixture('spa-only', `dev-route-rules-template-${projectSuffix}`)
  : new URL('./fixtures/spa-only/', import.meta.url)
const probe = runs ? probeDevServer(fixtureURL, '#build/route-rules.mjs') : undefined

await setupFixture(fixtureURL, runs)

describe.skipIf(!runs)('dev route rules template', () => {
  const fixture = editFixture(fileURLToPath(fixtureURL))

  afterEach(() => fixture.restore())

  it('keeps its contents when a page edit regenerates the app', async () => {
    const generated = probe!.templates()
    const contents = generated.at(-1)
    expect(contents).toContain('hasRedirects')
    expect(contents).not.toContain('_payload.json')

    // the new name changes the routes template, so the server records a generation
    const page = fixture.read('app/pages/index.vue').replace('Server-rendered index', 'Server-rendered index, edited')
    fixture.write('app/pages/index.vue', `<script setup>definePageMeta({ name: 'edited' })</script>\n${page}`)
    await expect.poll(() => $fetch<string>('/'), { timeout: 20_000 }).toContain('Server-rendered index, edited')
    await expect.poll(() => probe!.templates().length, { timeout: 20_000 }).toBeGreaterThan(generated.length)

    expect(new Set(probe!.templates().slice(generated.length))).toEqual(new Set([contents]))
  })
})
