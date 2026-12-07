import { describe, expect, it } from 'vitest'

import { createNitroFallbackResolvePlugin, createNitroVirtualImporterResolvePlugin, getNitroPackageResolutions } from '../src/nitro-resolve.ts'

describe('getNitroPackageResolutions', () => {
  it('maps nitro subpaths to the copy this package resolved', () => {
    const resolutions = getNitroPackageResolutions()

    expect(resolutions['nitro/h3']).toMatch(/nitro/)
    expect(resolutions['nitro/cache']).toMatch(/nitro/)
    // builder-only entries must not become bundleable
    expect(resolutions['nitro/builder']).toBeUndefined()
    expect(resolutions['nitro/vite']).toBeUndefined()
  })
})

describe('nitro resolution plugins', () => {
  const nitroResolutions = getNitroPackageResolutions()

  it('resolves nitro and its implicit dependencies for an importer that cannot reach them', async () => {
    const resolvers: any[] = [createNitroVirtualImporterResolvePlugin(nitroResolutions), createNitroFallbackResolvePlugin(nitroResolutions, () => undefined)]
    // Simulate repeated resolution probes returning a previously resolved ID.
    let cached: string | undefined
    const context = { resolve: () => Promise.resolve(cached ? { id: cached } : null) }
    const resolveId = async (source: string) => {
      for (const plugin of resolvers) {
        const filter = plugin.resolveId?.filter?.id
        if (filter && !filter.test(source)) { continue }
        const id = await plugin.resolveId?.handler?.call(context, source, '/project/.nuxt/paths.mjs')
        if (id) {
          cached = id
          return id
        }
      }
    }

    await expect(resolveId('nitro/runtime-config')).resolves.toMatch(/runtime-config/)
    await expect(resolveId('nitro/runtime-config')).resolves.toMatch(/runtime-config/)
    for (const [source, pkg] of [['nitro', 'nitro'], ['h3', 'h3'], ['h3/rules', 'h3'], ['srvx', 'srvx'], ['defu', 'defu'], ['consola', 'consola'], ['ofetch', 'ofetch'], ['crossws', 'crossws']]) {
      await expect(resolveId(source!), source).resolves.toMatch(new RegExp(`[\\\\/]${pkg}[\\\\/]`))
    }
    // builder-only nitro subpaths must not become bundleable
    await expect(resolveId('nitro/builder')).resolves.toBeUndefined()
    await expect(resolveId('nitro/vite')).resolves.toBeUndefined()
    await expect(resolveId('nitropack/runtime')).resolves.toBeUndefined()
    await expect(resolveId('h3x')).resolves.toBeUndefined()

    expect(resolvers[1].resolveId.order).toBe('post')
  })

  it('resolves nitro for a virtual importer', () => {
    const plugin = createNitroVirtualImporterResolvePlugin(nitroResolutions)

    for (const importer of ['#internal/nuxt/paths', '\0virtual:#internal/nuxt/paths']) {
      expect(plugin.resolveId.handler('nitro/runtime-config', importer)).toBe(nitroResolutions['nitro/runtime-config'])
    }
    expect(plugin.resolveId.handler('nitro/builder', '#internal/nuxt/paths')).toBeUndefined()
    expect(plugin.resolveId.handler('nitro/runtime-config', '/project/server/api/foo.ts')).toBeUndefined()
    expect(plugin.resolveId.order).toBe('pre')
  })
})
