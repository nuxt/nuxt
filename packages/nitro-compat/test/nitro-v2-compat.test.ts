import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { HookableCore } from 'hookable'
import { mockEvent } from 'nitro/h3'

const nitroApp = vi.hoisted(() => ({ hooks: undefined as unknown }))

vi.mock('nitro/app', () => ({ useNitroApp: () => nitroApp }))
vi.mock('nitro/cache', () => ({
  defineCachedHandler: (handler: (event: unknown) => unknown, options: { toResponse: (value: unknown, event: unknown) => unknown }) =>
    async (event: unknown) => options.toResponse(await handler(event), event),
}))
vi.mock('#nuxt-compat/app-config', () => ({}))

const { cachedEventHandler, defineCachedEventHandler, useNitroApp } = await import('../src/runtime/nitro-v2.ts')
const { wrapLegacyPlugin } = await import('../src/runtime/legacy-plugin.ts')
const { nitroCompatServerDiagnostics } = await import('../src/runtime/diagnostics.ts')

describe('nitro v2 `useNitroApp`', () => {
  it('returns the `nitroApp` a nitro v2 plugin receives', () => {
    nitroApp.hooks = new HookableCore()
    let received: unknown
    wrapLegacyPlugin((app) => { received = app })(nitroApp as any)

    expect(useNitroApp()).toBe(received)
    expect(useNitroApp().hooks).toBe((received as typeof nitroApp).hooks)
    expect(useNitroApp().hooks!.callHook('close')).toBeInstanceOf(Promise)
    expect('callHookWith' in useNitroApp().hooks!).toBe(true)
    expect('callHookParallel' in useNitroApp().hooks!).toBe(true)
    expect('hookOnce' in useNitroApp().hooks!).toBe(true)
  })

  it('exposes Hookable v5 methods on `useNitroApp().hooks`', async () => {
    nitroApp.hooks = new HookableCore()
    const hooks = useNitroApp().hooks as any
    const seen: number[] = []
    hooks.hookOnce('custom', (value: number) => {
      seen.push(value)
      return value * 2
    })

    const viaWith = hooks.callHookWith((fns: Array<(n: number) => number>, args: [number]) => fns.map(fn => fn(...args)), 'custom', 3)
    expect(viaWith).toEqual([6])
    expect(seen).toEqual([3])
    await expect(hooks.callHookParallel('custom', 4)).resolves.toEqual([])
  })

  it.each([false, true])('returns the `nitroApp` a named nitro v2 plugin receives (prerendering: %s)', (prerender) => {
    vi.stubGlobal('__TEST_PRERENDER__', prerender)
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8017').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      vi.unstubAllGlobals()
      report.mockRestore()
    })
    nitroApp.hooks = new HookableCore()
    const state = new WeakMap<object, string>()
    let received: any
    wrapLegacyPlugin((app) => {
      received = app
      state.set(app, 'plugin')
      app.hooks.hook('close', () => {})
    }, 'server/plugins/state.ts')(nitroApp as any)

    expect(useNitroApp()).toBe(received)
    expect(useNitroApp().hooks).toBe(received.hooks)
    expect(state.get(useNitroApp())).toBe('plugin')
    expect(report).toHaveBeenCalledTimes(prerender ? 1 : 0)
  })
})

describe('nitro v2 `defineCachedEventHandler`', () => {
  it.each([['defineCachedEventHandler', defineCachedEventHandler], ['cachedEventHandler', cachedEventHandler]] as const)('`%s` answers a handler that returns `null` with no content', async (_name, define) => {
    const response = await define(() => null)(mockEvent('http://nuxt/api/_nuxt_icon/custom.json?icons=nope'))

    expect(response.status).toBe(204)
  })

  it('passes on what any other handler returns', async () => {
    const data = { icons: {} }
    const response = await defineCachedEventHandler(() => data)(mockEvent('http://nuxt/api/icons'))
    expect(await response.json()).toEqual(data)
  })
})
