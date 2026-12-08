import { describe, expect, it } from 'vitest'
import '../src/impl.ts'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import { defu } from 'defu'
import { resolveNuxtOptions } from 'nuxt/config'

import type { WebpackConfigContext, WebpackOptions } from '../src/utils/config.ts'
import { createWebpackConfigContext, resolveWebpackOptions } from '../src/utils/config.ts'
import { style } from '../src/presets/style.ts'

function createNuxt (config: NuxtConfig = {}) {
  return { options: resolveNuxtOptions({ rootDir: '/project', dev: false, ...config }) } as Nuxt
}

function resolveStyleContext (nuxt: Nuxt, name: 'client' | 'server', webpackOptions = resolveWebpackOptions(nuxt)) {
  const ctx = createWebpackConfigContext(nuxt, webpackOptions)
  ctx.userConfig = defu(nuxt.options.webpack[`$${name}`], ctx.userConfig) as WebpackOptions
  ctx.name = name
  ctx.isServer = name === 'server'
  ctx.isClient = name === 'client'
  ctx.config = { module: { rules: [] }, optimization: { minimizer: [] }, plugins: [] }
  return ctx
}

function cssLoaderOptions (ctx: WebpackConfigContext, test: RegExp, variant: 'module' | 'plain') {
  const rule = (ctx.config.module!.rules! as any[]).find(rule => String(rule.test) === String(test))
  const use = rule.oneOf[variant === 'module' ? 0 : 1].use as Array<{ loader: string, options: any }>
  return use.find(loader => loader.loader === 'css-loader')!.options
}

describe('style', () => {
  it('gives every style rule the `importLoaders` count of its own chain', async () => {
    const ctx = resolveStyleContext(createNuxt(), 'client')
    await style(ctx)

    for (const rule of ctx.config.module!.rules! as any[]) {
      for (const { use } of rule.oneOf) {
        const index = use.findIndex((loader: { loader: string }) => loader.loader === 'css-loader')
        expect(use[index].options.importLoaders).toBe(use.length - index - 1)
      }
    }
  })

  it('exports only locals in the server build and leaves the client build alone', async () => {
    const nuxt = createNuxt()
    const webpackOptions = resolveWebpackOptions(nuxt)
    const client = resolveStyleContext(nuxt, 'client', webpackOptions)
    const server = resolveStyleContext(nuxt, 'server', webpackOptions)

    await style(client)
    await style(server)

    expect(cssLoaderOptions(client, /\.css$/i, 'module').modules).toEqual({ localIdentName: '[local]_[hash:base64:5]' })
    expect(cssLoaderOptions(client, /\.css$/i, 'plain').modules).toBeUndefined()
    expect(cssLoaderOptions(server, /\.css$/i, 'module').modules).toEqual({ localIdentName: '[local]_[hash:base64:5]', exportOnlyLocals: true })
    expect(webpackOptions.loaders.css.importLoaders).toBe(0)
    expect(webpackOptions.loaders.cssModules.importLoaders).toBe(0)
    expect(webpackOptions.loaders.cssModules.modules).toEqual({ localIdentName: '[local]_[hash:base64:5]' })
  })

  it.each([
    [undefined, true],
    [false, false],
    [true, true],
  ])('resolves a server `exportOnlyLocals: %s` to `%s`', async (exportOnlyLocals, expected) => {
    const nuxt = createNuxt({ webpack: { loaders: { cssModules: { modules: { exportOnlyLocals } as never } } } })
    const server = resolveStyleContext(nuxt, 'server')
    await style(server)

    expect(cssLoaderOptions(server, /\.css$/i, 'module').modules).toMatchObject({ exportOnlyLocals: expected })
  })
})
