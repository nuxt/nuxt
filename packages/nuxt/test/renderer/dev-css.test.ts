import { describe, expect, it, vi } from 'vitest'
import type { RendererContext } from 'vue-bundle-renderer/runtime'

import { refreshDevClientCss } from '../../src/runtime/server/renderer/dev-css.ts'
import type { NuxtRequestState, RendererEvent } from '../../src/runtime/server/renderer/runtime.ts'

function createRendererContext () {
  const rendererContext = {
    manifest: { '@vite/client': { file: '@vite/client', isEntry: true } },
    updateManifest: vi.fn((manifest: RendererContext['manifest']) => { rendererContext.manifest = manifest as typeof rendererContext.manifest }),
  }
  return rendererContext
}

function createEvent (nuxt: NuxtRequestState) {
  return { context: { nuxt } } as unknown as RendererEvent
}

describe('refreshDevClientCss', () => {
  it('patches the manifest with the CSS `~getDevClientCss` returns at the time of the call', async () => {
    const css = ['/assets/global.css']
    const event = createEvent({ '~getDevClientCss': () => Promise.resolve([...css]) })
    const rendererContext = createRendererContext()

    await refreshDevClientCss(event, rendererContext as unknown as RendererContext)
    expect(rendererContext.manifest['@vite/client']).toMatchObject({ css: ['/assets/global.css'] })

    css.push('/pages/late.vue?vue&type=style&index=0&lang.css')
    await refreshDevClientCss(event, rendererContext as unknown as RendererContext)
    expect(rendererContext.manifest['@vite/client']).toMatchObject({ css })
  })

  it('falls back to `~devClientCss` without a getter', async () => {
    const event = createEvent({ '~devClientCss': ['/assets/global.css'] })
    const rendererContext = createRendererContext()

    await refreshDevClientCss(event, rendererContext as unknown as RendererContext)
    expect(rendererContext.manifest['@vite/client']).toMatchObject({ css: ['/assets/global.css'] })
  })

  it('leaves the manifest alone when the CSS has not changed', async () => {
    const event = createEvent({ '~getDevClientCss': () => ['/assets/global.css'] })
    const rendererContext = createRendererContext()

    await refreshDevClientCss(event, rendererContext as unknown as RendererContext)
    await refreshDevClientCss(event, rendererContext as unknown as RendererContext)
    expect(rendererContext.updateManifest).toHaveBeenCalledTimes(1)
  })
})
