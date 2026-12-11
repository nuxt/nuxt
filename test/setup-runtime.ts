import { vi } from 'vitest'

vi.mock('#app/compat/idle-callback', () => ({
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  requestIdleCallback: (cb: Function) => cb(),
  cancelIdleCallback: () => {},
}))

// the test app has no pages: give it the catch-all route that `test/nuxt/utils/routes.ts` starts from
vi.mock('#build/routes', async (importOriginal) => {
  const [mod, { baseRoutes }, { createTestResolver }] = await Promise.all([
    importOriginal<typeof import('#build/routes')>(),
    import('./nuxt/utils/routes'),
    import('./compile-routes'),
  ])
  const resolver = createTestResolver(baseRoutes)
  return { ...mod, records: resolver.getRoutes(), createResolver: () => resolver }
})
