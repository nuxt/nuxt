import { createHooks } from 'hookable'
import { describe, expect, it, vi } from 'vitest'
import type { Nitro } from 'nitro/types'
import type { Nuxt } from '@nuxt/schema'
import type { Plugin, ViteDevServer } from 'vite'
import { NATIVE_RUNTIME_PLUGIN } from '@nuxt/kit/internal'

import { NitroVirtualBridge } from '../src/vite.ts'

function setup (dev: boolean, plugins: Plugin[] = []) {
  const contents = { config: 'export const policy = 1' }
  const nuxtHooks = createHooks()
  const nitroHooks = createHooks()
  const nuxt = { options: { dev, typesDir: '/app/.nuxt' }, hook: nuxtHooks.hook.bind(nuxtHooks) } as unknown as Nuxt
  const nitro = { hooks: nitroHooks, options: { buildDir: '/app/.nuxt', virtual: { '#config': () => contents.config } } } as unknown as Nitro

  const plugin = NitroVirtualBridge(nuxt, nitro)
  const environment = {
    config: { root: '/app' },
    moduleGraph: { getModuleById: (id: string) => ({ id }) },
    reloadModule: vi.fn(),
  }
  ;(plugin.configureServer as (server: ViteDevServer) => void)({ config: { plugins }, environments: { ssr: environment } } as unknown as ViteDevServer)
  const id = (plugin.resolveId as { handler: (id: string) => string }).handler('#config')
  const load = () => (plugin.load as { handler: (this: unknown, id: string) => Promise<unknown> }).handler.call({ environment }, id)

  return { contents, environment, id, load, nuxtHooks, nitroHooks }
}

describe('NitroVirtualBridge', () => {
  it.each(['nitro config', 'app templates'])('should reload a virtual module whose contents changed with the %s', async (source) => {
    const { contents, environment, id, load, nuxtHooks, nitroHooks } = setup(true)
    const update = () => source === 'nitro config' ? nitroHooks.callHook('build:reload') : nuxtHooks.callHook('app:templatesGenerated')
    await load()

    await update()
    expect(environment.reloadModule).not.toHaveBeenCalled()

    contents.config = 'export const policy = 2'
    await update()
    expect(environment.reloadModule).toHaveBeenCalledExactlyOnceWith({ id })
  })

  it('should not reload a virtual module when the dev server restarts', async () => {
    const { contents, environment, load, nitroHooks } = setup(true, [{ name: NATIVE_RUNTIME_PLUGIN, api: { refresh: () => Promise.resolve(true) } }])
    await load()
    contents.config = 'export const policy = 2'
    await nitroHooks.callHook('build:reload')
    expect(environment.reloadModule).not.toHaveBeenCalled()
  })

  it('should not reload virtual modules outside development', async () => {
    const { contents, environment, load, nitroHooks } = setup(false)
    await load()
    contents.config = 'export const policy = 2'
    await nitroHooks.callHook('build:reload')
    expect(environment.reloadModule).not.toHaveBeenCalled()
  })
})
