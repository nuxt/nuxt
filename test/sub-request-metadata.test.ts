import { describe, expect, it } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'

import { isNitropack, runsOnceInMatrix, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

interface ChildMetadata {
  ip: string | null
  runtime: string | null
  waitUntil: string
  marker: string | null
  internal: boolean
  parentState: string | null
  hasParentRequest: boolean
}

const runs = runsOnceInMatrix || (runsOncePerEnvInMatrix && !isNitropack)

await setupFixture('basic', runs)

describe.skipIf(!runs || isNitropack)('metadata of the request a sub-request comes from', () => {
  it('is inherited by `serverFetch`, whose context stays the internal marker', async () => {
    const child = await $fetch<ChildMetadata>('/api/sub-request-metadata/server-fetch')

    expect(child).toMatchObject({ ip: await ownIp(), marker: null, internal: true, parentState: null })
    expect(child.runtime).toBe('node')
    expect(child.waitUntil).toBe('function')
  })

  it('is inherited by the `useRequestFetch` of a rendering page, whose context carries no `nuxt` state', async () => {
    const html = await $fetch<string>('/sub-request-metadata')

    expect(html).toContain(`<pre id="ip">${await ownIp()}</pre>`)
    expect(html).toContain('<pre id="runtime">node</pre>')
    expect(html).toContain('<pre id="wait-until">function</pre>')
    expect(html).toContain('<pre id="marker">parent</pre>')
    expect(html).toContain('<pre id="internal">false</pre>')
    expect(html).toContain('<pre id="parent-state"></pre>')
  })
})

describe.skipIf(!runs)('the parent request a sub-request is given', () => {
  it('is not added to the context of the request it dispatches', async () => {
    expect((await $fetch<ChildMetadata>('/api/sub-request-metadata/server-fetch')).hasParentRequest).toBe(false)
    expect(await $fetch<string>('/sub-request-metadata')).toContain('<pre id="has-parent-request">false</pre>')
  })
})

/** The ip a request of this client reaches the app with, which a sub-request inherits. */
async function ownIp () {
  const child = await $fetch<ChildMetadata>('/api/sub-request-metadata/child')
  return child.ip
}
