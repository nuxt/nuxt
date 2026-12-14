import { afterEach, describe, expect, it, vi } from 'vitest'

const nuxtApp = {
  ssrContext: {} as Record<string, unknown>,
  callHook: () => Promise.resolve(),
  $router: {
    resolve: (to: string) => ({ fullPath: to, href: to }),
    afterEach: () => {},
  },
}

vi.mock('#app/nuxt', () => ({
  useNuxtApp: () => nuxtApp,
  tryUseNuxtApp: () => nuxtApp,
  useRuntimeConfig: () => ({ app: { baseURL: '/' } }),
  isInComponentSetup: () => false,
}))

const requireExternalForOpen = vi.hoisted(() => ({ value: false }))

vi.mock('#build/nuxt.config.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#build/nuxt.config.mjs')>()
  return {
    ...actual,
    get navigateToRequireExternalForOpen () {
      return requireExternalForOpen.value
    },
  }
})

const { navigateTo } = await import('../src/app/composables/router.ts')

describe('navigateTo on the server', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    requireExternalForOpen.value = false
    nuxtApp.ssrContext = {}
  })

  it('requires `external` to open an external URL when compatibilityVersion >= 5', () => {
    vi.stubGlobal('__TEST_SERVER__', true)
    requireExternalForOpen.value = true
    expect(() => navigateTo('https://example.com', { open: { target: '_blank' } })).toThrow(expect.objectContaining({ code: 'NUXT_E2001' }))
    expect(() => navigateTo('https://example.com', { external: true, open: { target: '_blank' } })).not.toThrow()
    expect(nuxtApp.ssrContext['~renderResponse']).toBeUndefined()
  })

  it('does not redirect when the `open` option is passed', async () => {
    vi.stubGlobal('__TEST_SERVER__', true)
    await expect(Promise.resolve(navigateTo('/internal', { open: { target: '_blank' } }))).resolves.toBeUndefined()
    await expect(Promise.resolve(navigateTo('https://example.com', { external: true, open: { target: '_blank' } }))).resolves.toBeUndefined()
    expect(nuxtApp.ssrContext['~renderResponse']).toBeUndefined()
  })

  const urls = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>']
  const externals = [undefined, true]

  it.each(urls.flatMap(url => externals.map(external => [url, external] as const)))(
    'rejects %s when the `open` option is passed (external: %s)',
    (url, external) => {
      vi.stubGlobal('__TEST_SERVER__', true)

      expect(() => navigateTo(url, { external, open: { target: '_blank' } })).toThrow(
        expect.objectContaining({ code: 'NUXT_E2002' }),
      )
      expect(nuxtApp.ssrContext['~renderResponse']).toBeUndefined()
    },
  )

  it('redirects without the `open` option', async () => {
    vi.stubGlobal('__TEST_SERVER__', true)
    await navigateTo('/internal')
    expect((nuxtApp.ssrContext['~renderResponse'] as { headers: Record<string, string> }).headers.location).toBe('/internal')
  })
})
