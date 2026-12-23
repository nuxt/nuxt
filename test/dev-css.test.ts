import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { isDev, isWebpack, projectSuffix, runsOncePerBuildInMatrix } from './matrix'
import { copyFixture, editFixture } from './fixture-copy'
import { setupFixture } from './utils'

const runs = isDev && !isWebpack && runsOncePerBuildInMatrix

const fixtureURL = runs
  ? copyFixture('server-page-css', `dev-css-${projectSuffix}`)
  : new URL('./fixtures/server-page-css/', import.meta.url)

await setupFixture(fixtureURL, runs)

describe.skipIf(!runs)('dev css links', () => {
  const fixture = editFixture(fileURLToPath(fixtureURL))

  afterEach(() => fixture.restore())

  it('links the styles of a route in the first response for it', async () => {
    const html = await $fetch<string>('/normal')

    expect(html).toMatch(/<link[^>]+href="[^"]*\/pages\/normal\.vue\?vue&type=style[^"]*"/)
    expect(html).toMatch(/<link[^>]+href="[^"]*\/components\/SharedChild\.vue\?vue&type=style[^"]*"/)
  })

  it('links the styles of a page created after the server started in its first response', async () => {
    fixture.write('app/pages/late.vue', [
      '<template><main class="late">late</main></template>',
      '<style scoped>.late { color: purple; }</style>',
      '',
    ].join('\n'))

    const deadline = Date.now() + 15_000
    let res = await fetch('/late')
    while (res.status === 404 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 250))
      res = await fetch('/late')
    }

    expect(res.status).toBe(200)
    expect(await res.text()).toMatch(/<link[^>]+href="[^"]*\/pages\/late\.vue\?vue&type=style[^"]*"/)
  })
})
