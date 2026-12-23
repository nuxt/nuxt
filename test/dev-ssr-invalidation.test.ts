import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'

import { isDev, isWebpack, projectSuffix, runsOncePerEnvInMatrix } from './matrix'
import { copyFixture, editFixture } from './fixture-copy'
import { setupFixture } from './utils'
import { withAllowedLogsAsync } from './capture-console.ts'

const runs = isDev && !isWebpack && runsOncePerEnvInMatrix

const fixtureURL = runs
  ? copyFixture('server-page-css', `dev-ssr-invalidation-${projectSuffix}`)
  : new URL('./fixtures/server-page-css/', import.meta.url)

if (runs) {
  mkdirSync(new URL('./server/api/', fixtureURL), { recursive: true })
  writeFileSync(new URL('./server/api/worker-id.get.ts', fixtureURL), [
    `import { defineEventHandler } from 'nitro/h3'`,
    'const id = crypto.randomUUID()',
    'export default defineEventHandler(() => ({ id }))',
    '',
  ].join('\n'))
}

await setupFixture(fixtureURL, runs)

describe.skipIf(!runs)('dev ssr invalidation', () => {
  const fixture = editFixture(fileURLToPath(fixtureURL))
  const render = (path: string) => $fetch<string>(path, { responseType: 'text' })
  let workerId: string

  beforeAll(async () => {
    workerId = (await $fetch<{ id: string }>('/api/worker-id')).id
  })

  afterEach(async () => {
    fixture.restore()
    await expect.poll(() => render('/normal'), { timeout: 10_000 }).toContain('This is a normal page.')
    await expect.poll(() => render('/normal'), { timeout: 10_000 }).toContain('Rendered both inside a server component and on a normal page')
    await expect.poll(() => render('/normal'), { timeout: 10_000 }).not.toContain('app was edited')
    expect((await $fetch<{ id: string }>('/api/worker-id')).id).toBe(workerId)
  })

  it('renders an edit to a page', async () => {
    fixture.replace('app/pages/normal.vue', 'This is a normal page.', 'This page was edited.')

    await expect.poll(() => render('/normal'), { timeout: 10_000 }).toContain('This page was edited.')
  })

  it('renders an edit to the app component', async () => {
    fixture.replace('app/app.vue', '<NuxtPage />', '<NuxtPage />\n    <p>app was edited</p>')

    await expect.poll(() => render('/normal'), { timeout: 10_000 }).toContain('app was edited')
  })

  it('renders an edit to a component a page imports', async () => {
    fixture.replace('app/components/SharedChild.vue', 'Rendered both inside', 'Edited, rendered both inside')

    await expect.poll(() => render('/normal'), { timeout: 10_000 }).toContain('Edited, rendered both inside')
  })

  it('renders a page created after the server started', async () => {
    fixture.write('app/pages/late.vue', '<template><main>late page</main></template>\n')

    await expect.poll(() => render('/late').catch(() => ''), { timeout: 15_000 }).toContain('late page')
  })

  it('renders a component created after the server started', () => withAllowedLogsAsync(async () => {
    fixture.write('app/components/LateBadge.vue', '<template><span>late badge</span></template>\n')
    fixture.replace('app/pages/normal.vue', '<SharedChild />', '<SharedChild />\n    <LateBadge />')

    await expect.poll(() => render('/normal'), { timeout: 15_000 }).toContain('late badge')
  }, [/^\[NUXT_B4012\]/]))
})
