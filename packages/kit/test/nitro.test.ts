import { createHooks } from 'hookable'
import type { Nuxt, NuxtServerBuilderMeta, ServerRouteInfo, ServerRouteMetadata } from 'nuxt/schema'
import { describe, expect, it, vi } from 'vitest'
import { findWorkspaceDir } from 'pkg-types'
import { createRouter as createRadix3Router } from 'radix3'
import { addRoute, createRouter as createRou3Router, findRoute } from 'rou3'

import { checkNuxtCompatibility, getNitroVersion, isNuxtMajorVersion } from '../src/compatibility.ts'
import { runWithNuxtContext } from '../src/context.ts'
import { kitDiagnostics } from '../src/diagnostics/kit-api.ts'
import { defineNuxtModule } from '../src/module/define.ts'

import { addDevServerHandler, addNitroPlugin, addRendererPlugin, addServerHandler, addServerImports, addServerImportsDir, addServerPlugin, addServerRouteMetadata, extendServerRoutes, getHostServerApis, kServerApi, kUnusedVariants, resolveServerVariant } from '../src/nitro.ts'
import { addServerTemplate } from '../src/template.ts'

const serverApiOf = (entry: object) => (entry as Record<symbol, string | undefined>)[kServerApi]
const unusedVariantsOf = (entry: object) => (entry as Record<symbol, string[] | undefined>)[kUnusedVariants]

const repoRoot = await findWorkspaceDir()

function createMockNuxt (nitroVersion?: string) {
  const hooks = createHooks()
  return {
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
    _version: '4.0.0',
    _nitro: nitroVersion
      ? { meta: { version: nitroVersion, majorVersion: Number.parseInt(nitroVersion, 10) } }
      : undefined,
    options: {
      debug: false,
      experimental: {},
      modulesDir: [],
      serverHandlers: [],
      devServerHandlers: [],
      _serverPlugins: [],
      _rendererPlugins: [],
      _serverTemplates: {},
      extensions: ['.js', '.ts', '.mjs'],
      alias: {},
      build: { transpile: [] },
      _installedModules: [],
      _layers: [{ config: { rootDir: '/project', srcDir: '/project' }, cwd: '/project' }],
      rootDir: '/project',
      srcDir: '/project',
      dir: {},
      nitro: {},
    },
  } as unknown as Nuxt
}

function stampNitroMajor (nuxt: Nuxt, value: unknown) {
  (nuxt.options as { _nitroMajor?: unknown })._nitroMajor = value
}

function withServerBuilder (nuxt: Nuxt, name: string, meta: NuxtServerBuilderMeta | undefined): Nuxt {
  nuxt._serverBuilder = { name, bundle: () => Promise.resolve(), meta }
  ;(nuxt.options as any).server = { builder: name }
  return nuxt
}

describe('getNitroVersion', () => {
  it('reads the engine from the meta of the loaded server builder', () => {
    const nuxt = withServerBuilder(createMockNuxt('2.11.0'), 'my-server', { contract: 1, serverApis: ['nitro3', 'nuxt', 'nitro2'], engine: { name: 'nitro', major: 3 }, serverBuild: 'either' })
    expect(getNitroVersion(nuxt)).toBe(3)
  })

  it('has no version for a loaded server builder without a nitro engine', () => {
    const nuxt = withServerBuilder(createMockNuxt('3.0.1'), 'my-server', { contract: 1, serverApis: ['nuxt'], serverBuild: 'environment' })
    nuxt.options.rootDir = repoRoot
    expect(getNitroVersion(nuxt)).toBeUndefined()

    const other = withServerBuilder(createMockNuxt('3.0.1'), 'my-server', { contract: 1, serverApis: ['nuxt'], engine: { name: 'other', major: 3 }, serverBuild: 'separate' })
    expect(getNitroVersion(other)).toBeUndefined()

    const undeclared = withServerBuilder(createMockNuxt('3.0.1'), 'my-server', undefined)
    expect(getNitroVersion(undeclared)).toBeUndefined()
  })

  it('uses the initialized nitro instance metadata', () => {
    expect(getNitroVersion(createMockNuxt('2.11.0'))).toBe(2)
    expect(getNitroVersion(createMockNuxt('3.0.1'))).toBe(3)
  })

  it('falls back to package resolution, preferring the package matching the host nuxt major', () => {
    // this workspace has both nitro v3 and nitropack v2 installed
    const nuxt = createMockNuxt()
    nuxt.options.rootDir = repoRoot
    expect(getNitroVersion(nuxt)).toBe(2)

    const nuxt5 = createMockNuxt()
    nuxt5.options.rootDir = repoRoot
    ;(nuxt5 as any)._version = '5.0.0'
    expect(getNitroVersion(nuxt5)).toBe(3)
  })

  it('resolves the package without reporting a missing nuxt version', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const nuxt = createMockNuxt()
    nuxt.options.rootDir = repoRoot
    delete (nuxt as any)._version

    expect(getNitroVersion(nuxt)).toBe(3)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    error.mockRestore()
    warn.mockRestore()
  })

  it('prefers the `_nitroMajor` marker an older host stamps over the nitro instance', () => {
    const nuxt = createMockNuxt('3.0.1')
    stampNitroMajor(nuxt, 2)
    expect(getNitroVersion(nuxt)).toBe(2)
  })

  it('is reliable during setup via the marker when package resolution fails', () => {
    // simulates a non-hoisted layout: nothing resolvable from the project, no
    // initialized nitro instance, only the marker the host stamped before modules ran
    const nuxt = createMockNuxt()
    nuxt.options.rootDir = '/nonexistent-root'
    nuxt.options.modulesDir = ['/nonexistent-root/node_modules']
    stampNitroMajor(nuxt, 3)
    expect(getNitroVersion(nuxt)).toBe(3)
  })

  it('ignores a nonsense marker rather than propagating it', () => {
    for (const value of [0, 1, 4, -3, 2.5, Number.NaN, 'three', null]) {
      const nuxt = createMockNuxt('3.0.1')
      stampNitroMajor(nuxt, value)
      // falls through to the initialized instance rather than answering `1`
      expect(getNitroVersion(nuxt)).toBe(3)
    }
  })
})

describe('nitro detection on an older Nuxt host', () => {
  /**
   * An older host has no `_nitro`, so detection falls back to package
   * resolution. Nothing about that path may throw, whatever the host's option
   * shape looks like.
   */
  function createHostileHost () {
    const nuxt = createMockNuxt()
    Object.defineProperty(nuxt.options, 'modulesDir', {
      get () {
        throw new Error('modulesDir is unavailable on this host')
      },
    })
    return nuxt
  }

  it('degrades to `undefined` instead of throwing when resolution misbehaves', () => {
    expect(getNitroVersion(createHostileHost())).toBeUndefined()
  })

  it('does not throw when the Nuxt instance has no options', () => {
    // resolution still falls back to kit's own vicinity, which is nitro v3 here
    expect(() => getNitroVersion({} as Nuxt)).not.toThrow()
  })

  it('resolves the nitro version from an unresolvable project without throwing', () => {
    const nuxt = createMockNuxt()
    nuxt.options.rootDir = '/nonexistent-root'
    nuxt.options.modulesDir = ['/nonexistent-root/node_modules']
    expect(() => getNitroVersion(nuxt)).not.toThrow()
  })

  it('registers server code even when detection fails', () => {
    const nuxt = createHostileHost()
    runWithNuxtContext(nuxt, () => {
      addServerHandler({ route: '/plain', handler: '/handler.ts' })
      addServerHandler({ route: '/variants', handler: { nitro2: '/handler.v2.ts', nuxt: '/handler.ts' } })
      addNitroPlugin('/plugins/legacy.ts')
    })
    expect(nuxt.options.serverHandlers.map(h => h.route)).toEqual(['/plain', '/variants'])
    expect(nuxt.options._serverPlugins).toEqual([{ plugin: '/plugins/legacy.ts', compatibility: undefined, unused: [] }])
  })

  it('does not throw from `checkNuxtCompatibility` when the nitro version is unknown', async () => {
    await expect(checkNuxtCompatibility({ nitro: '^3.0.0' }, createHostileHost())).resolves.toHaveLength(0)
  })
})

describe('checkNuxtCompatibility', () => {
  it('reports an issue when the nitro constraint is not satisfied', async () => {
    const issues = await checkNuxtCompatibility({ nitro: '^3.0.0' }, createMockNuxt('2.11.0'))
    expect(issues).toHaveLength(1)
    expect(issues[0]!.name).toBe('nitro')
  })

  it('passes when the nitro constraint is satisfied', async () => {
    expect(await checkNuxtCompatibility({ nitro: '^3.0.0' }, createMockNuxt('3.0.1'))).toHaveLength(0)
    expect(await checkNuxtCompatibility({ nitro: '>=2.0.0' }, createMockNuxt('2.11.0'))).toHaveLength(0)
  })
})

describe('isNuxtMajorVersion', () => {
  it('detects Nuxt 5', () => {
    const nuxt = createMockNuxt()
    expect(isNuxtMajorVersion(5, nuxt)).toBe(false)
    ;(nuxt as any)._version = '5.0.0-0'
    expect(isNuxtMajorVersion(5, nuxt)).toBe(true)
  })
})

describe('getHostServerApis', () => {
  it('orders what a nitro host runs, most preferred first', () => {
    expect(getHostServerApis(createMockNuxt('3.0.1'))).toEqual(['nitro3', 'nuxt', 'nitro2'])
    expect(getHostServerApis(createMockNuxt('2.11.0'))).toEqual(['nitro2', 'nuxt'])
  })

  it('only runs portable code under a server builder that is not nitro', () => {
    for (const builder of ['@nuxt/vite-server', '/project/server-builder.ts', { bundle: () => Promise.resolve() }]) {
      const nuxt = createMockNuxt('3.0.1')
      ;(nuxt.options as any).server = { builder }
      expect(getHostServerApis(nuxt)).toEqual(['nuxt'])
    }
  })

  it('recognises the nitro builder given as a file path on a host that has not loaded its meta', () => {
    for (const builder of ['@nuxt/nitro-server', '/repo/node_modules/@nuxt/nitro-server/dist/index.mjs', '/repo/packages/nitro-server/src/index.ts']) {
      const nuxt = createMockNuxt('3.0.1')
      ;(nuxt.options as any).server = { builder }
      expect(getHostServerApis(nuxt)).toEqual(['nitro3', 'nuxt', 'nitro2'])
    }
  })

  it('recognises the nitropack builder given as a name or a file path on a host that has not loaded its meta', () => {
    for (const builder of ['@nuxt/nitropack-server', '/repo/node_modules/@nuxt/nitropack-server/dist/index.mjs', '/repo/packages/nitropack-server/src/index.ts']) {
      const nuxt = createMockNuxt('2.11.0')
      ;(nuxt.options as any).server = { builder }
      expect(getHostServerApis(nuxt)).toEqual(['nitro2', 'nuxt'])
    }
  })

  it('reads the server APIs from the meta of the loaded server builder', () => {
    const nuxt = withServerBuilder(createMockNuxt('3.0.1'), '/project/custom-builder.ts', { contract: 1, serverApis: ['nitro2', 'nuxt'], engine: { name: 'nitro', major: 2 }, serverBuild: 'separate' })
    expect(getHostServerApis(nuxt)).toEqual(['nitro2', 'nuxt'])
    expect(getNitroVersion(nuxt)).toBe(2)
  })

  it('treats a loaded server builder without meta as running portable code only', () => {
    const nuxt = withServerBuilder(createMockNuxt('3.0.1'), '@nuxt/nitro-server', undefined)
    expect(getHostServerApis(nuxt)).toEqual(['nuxt'])
  })

  it('is unknown when nothing identifies the host', () => {
    const nuxt = createMockNuxt()
    Object.defineProperty(nuxt.options, 'modulesDir', { get () { throw new Error('unavailable') } })
    expect(getHostServerApis(nuxt)).toBeUndefined()
  })
})

describe('wildcard base route matchers', () => {
  function radix3Matches (route: string, path: string) {
    const router = createRadix3Router()
    router.insert(route, { route })
    return router.lookup(path) !== null
  }

  function rou3Matches (route: string, path: string) {
    const router = createRou3Router()
    addRoute(router, 'GET', route, { route })
    return findRoute(router, 'GET', path) !== undefined
  }

  const cases = [
    { path: '/fonts', radix3: false, rou3: true, route: '/fonts/**' },
    { path: '/fonts/', radix3: false, rou3: true, route: '/fonts/**' },
    { path: '/fonts/roboto.css', radix3: true, rou3: true, route: '/fonts/**' },
    { path: '/raw', radix3: false, rou3: false, route: '/raw/**:slug' },
    { path: '/raw/', radix3: false, rou3: false, route: '/raw/**:slug' },
    { path: '/raw/recipe', radix3: true, rou3: true, route: '/raw/**:slug' },
  ]

  it.each(cases)('$route matches $path: radix3 $radix3, rou3 $rou3', ({ route, path, radix3, rou3 }) => {
    expect(radix3Matches(route, path)).toBe(radix3)
    expect(rou3Matches(route, path)).toBe(rou3)
  })
})

describe('addServerHandler', () => {
  it('registers a handler with the method its filename implies', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/test', handler: '/handlers/test.get.ts' }))
    expect(nuxt.options.serverHandlers).toEqual([
      { method: 'GET', route: '/test', handler: '/handlers/test.get.ts' },
    ])
  })

  it.each([
    ['2.11.0', 4, 'post'],
    ['2.11.0', 5, 'post'],
    ['3.0.1', 4, 'POST'],
    ['3.0.1', 5, 'POST'],
  ])('registers the method its filename implies on nitro %s with compatibility version %i as %s', (nitroVersion, compatibilityVersion, method) => {
    const nuxt = createMockNuxt(nitroVersion)
    ;(nuxt.options as any).future = { compatibilityVersion }
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/test', handler: '/handlers/test.post.ts' }))
    expect(nuxt.options.serverHandlers).toEqual([
      { method, route: '/test', handler: '/handlers/test.post.ts' },
    ])
  })

  it('registers the implementation this host runs, of one per server API', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addServerHandler({
      route: '/test',
      handler: { nuxt: '/handlers/test.ts', nitro2: '\\handlers\\test.v2.ts' },
    }))
    expect(nuxt.options.serverHandlers).toEqual([
      { method: undefined, route: '/test', handler: '/handlers/test.ts' },
    ])
    expect(serverApiOf(nuxt.options.serverHandlers[0]!)).toBe('nuxt')
    expect(unusedVariantsOf(nuxt.options.serverHandlers[0]!)).toEqual(['/handlers/test.v2.ts'])
  })

  it('registers the nitro v2 implementation on a nitro v2 host', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => addServerHandler({
      route: '/test',
      handler: { nuxt: '/handlers/test.ts', nitro2: '/handlers/test.v2.ts', nitro3: '/handlers/test.v3.ts' },
    }))
    expect(nuxt.options.serverHandlers.map(h => h.handler)).toEqual(['/handlers/test.v2.ts'])
  })

  it('reports and skips a registration whose implementations the host cannot run', () => {
    const report = vi.spyOn(kitDiagnostics, 'NUXT_B8024').mockImplementation(() => ({}) as any)
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/test', handler: { nitro3: '/handlers/test.v3.ts' } }))
    expect(nuxt.options.serverHandlers).toEqual([])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ api: 'addServerHandler', declared: 'nitro3' })
    report.mockRestore()
  })

  it('registers the base path of a wildcard route on a nitro v2 host', () => {
    // h3 v1 routes with radix3, where `/_fonts/**` does not match `/_fonts` itself
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/_fonts/**', handler: { nitro2: '/handlers/fonts.v2.ts', nuxt: '/handlers/fonts.ts' } }))
    expect(nuxt.options.serverHandlers).toMatchObject([
      { route: '/_fonts/**', handler: '/handlers/fonts.v2.ts' },
      { route: '/_fonts', handler: '/handlers/fonts.v2.ts' },
    ])
    expect(serverApiOf(nuxt.options.serverHandlers[1]!)).toBe('nitro2')
    expect(unusedVariantsOf(nuxt.options.serverHandlers[1]!)).toEqual(['/handlers/fonts.ts'])
  })

  it('leaves a wildcard route alone where the host router matches the base path', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/_fonts/**', handler: '/handlers/fonts.ts' }))
    expect(nuxt.options.serverHandlers.map(handler => handler.route)).toEqual(['/_fonts/**'])
  })

  it('does not add a base route for a named catch-all on a nitro v2 host', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/_raw/**:slug', handler: { nitro2: '/handlers/raw.v2.ts', nuxt: '/handlers/raw.ts' } }))
    expect(nuxt.options.serverHandlers.map(handler => handler.route)).toEqual(['/_raw/**:slug'])
  })

  it('does not add a base route for a named catch-all on a nitro v3 host', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/_raw/**:slug', handler: '/handlers/raw.ts' }))
    expect(nuxt.options.serverHandlers.map(handler => handler.route)).toEqual(['/_raw/**:slug'])
  })

  it('does not add a base route that would shadow another handler', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => {
      // `/**` would give the renderer's own route to the module
      addServerHandler({ route: '/**', handler: '/handlers/catch-all.ts' })
      // middleware is mounted with `app.use()` in nitro v2, so it runs on the base already
      addServerHandler({ route: '/_mw/**', middleware: true, handler: '/handlers/mw.ts' })
      // and the author may have registered the pair themselves
      addServerHandler({ route: '/_icons', handler: '/handlers/icons.ts' })
      addServerHandler({ route: '/_icons/**', handler: '/handlers/icons.ts' })
      // or given the base path to a different handler entirely, which keeps the route
      addServerHandler({ route: '/_img', handler: '/handlers/img-meta.ts' })
      addServerHandler({ route: '/_img/**', handler: '/handlers/img.ts' })
    })
    expect(nuxt.options.serverHandlers.map(handler => handler.route)).toEqual(['/**', '/_mw/**', '/_icons', '/_icons/**', '/_img', '/_img/**'])
  })

  it('adds a base route where an existing handler on it takes another method', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => {
      addServerHandler({ route: '/_icons', method: 'post', handler: '/handlers/icons-upload.ts' })
      addServerHandler({ route: '/_icons/**', method: 'get', handler: '/handlers/icons.ts' })
    })
    expect(nuxt.options.serverHandlers).toMatchObject([
      { route: '/_icons', method: 'post' },
      { route: '/_icons/**', method: 'get' },
      { route: '/_icons', method: 'get', handler: '/handlers/icons.ts' },
    ])
  })

  it('does not add a base route where the handler on it takes the same method in another case', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => {
      addServerHandler({ route: '/_icons', method: 'GET', handler: '/handlers/icons.ts' })
      addServerHandler({ route: '/_icons/**', method: 'get', handler: '/handlers/icons.ts' })
    })
    expect(nuxt.options.serverHandlers.map(handler => handler.route)).toEqual(['/_icons', '/_icons/**'])
  })

  it('adds a base route for a methodless wildcard where the handler on it takes one method', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => {
      addServerHandler({ route: '/_icons', method: 'post', handler: '/handlers/icons-upload.ts' })
      addServerHandler({ route: '/_icons/**', handler: '/handlers/icons.ts' })
    })
    expect(nuxt.options.serverHandlers).toMatchObject([
      { route: '/_icons', method: 'post' },
      { route: '/_icons/**', method: undefined },
      { route: '/_icons', method: undefined, handler: '/handlers/icons.ts' },
    ])
  })

  it('takes the filename convention from the implementation it registered', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addServerHandler({ handler: { nitro2: '/handlers/test.post.ts' } }))
    expect(nuxt.options.serverHandlers[0]!.method).toBe('POST')
  })

  it('writes an entry a host older than this kit can consume', () => {
    // an older host hands `serverHandlers` entries straight to nitro v2, so nothing beyond
    // the keys nitro knows may be enumerable on them
    const nuxt = createMockNuxt('2.11.0')
    delete (nuxt.options as { _serverPlugins?: unknown })._serverPlugins
    runWithNuxtContext(nuxt, () => {
      addServerHandler({ route: '/test', handler: { nitro2: '/handlers/test.v2.ts', nuxt: '/handlers/test.ts' } })
      addNitroPlugin({ nitro2: '/plugins/test.v2.ts', nitro3: '/plugins/test.v3.ts' })
    })
    expect(JSON.parse(JSON.stringify(nuxt.options.serverHandlers))).toEqual([
      { route: '/test', handler: '/handlers/test.v2.ts' },
    ])
    expect(Object.keys(nuxt.options.serverHandlers[0]!).sort()).toEqual(['handler', 'method', 'route'])
    expect(nuxt.options.nitro.plugins).toEqual(['/plugins/test.v2.ts'])
  })

  it('rejects a variant key that is not a server API', () => {
    const nuxt = createMockNuxt('3.0.1')
    let error: (Error & { code?: string }) | undefined
    try {
      runWithNuxtContext(nuxt, () => addServerHandler({ route: '/test', handler: { nitro4: '/handlers/test.ts' } as any }))
    } catch (e) {
      error = e as Error
    }
    expect(error?.code).toBe('NUXT_B8025')
    expect(nuxt.options.serverHandlers).toEqual([])
  })

  it('registers into the array a server builder already holds', () => {
    const nuxt = createMockNuxt('3.0.1')
    const handlers = nuxt.options.serverHandlers
    runWithNuxtContext(nuxt, () => {
      addServerHandler({ route: '/early', handler: '/handlers/early.ts' })
      addServerHandler({ route: '/late', handler: { nitro3: '/handlers/late.ts' } })
    })
    expect(handlers[1]!.handler).toBe('/handlers/late.ts')
    expect(handlers.map(h => h.route)).toEqual(['/early', '/late'])
    expect(nuxt.options.serverHandlers).toBe(handlers)
  })
})

describe('addDevServerHandler', () => {
  it('registers the implementation this host runs', () => {
    const nuxt = createMockNuxt('3.0.1')
    const v2 = () => {}
    const v3 = { fetch: () => new Response() }
    runWithNuxtContext(nuxt, () => addDevServerHandler({ route: '/test', handler: { nitro2: v2, nitro3: v3 } }))
    expect(nuxt.options.devServerHandlers).toEqual([{ route: '/test', handler: v3 }])
    expect(serverApiOf(nuxt.options.devServerHandlers[0]!)).toBe('nitro3')
  })

  it('registers the base path of a wildcard route on a nitro v2 host', () => {
    const nuxt = createMockNuxt('2.11.0')
    const v2 = () => {}
    const portable = () => {}
    runWithNuxtContext(nuxt, () => addDevServerHandler({ route: '/_fonts/**', handler: { nitro2: v2, nuxt: portable } }))
    expect(nuxt.options.devServerHandlers).toEqual([
      { route: '/_fonts/**', handler: v2 },
      { route: '/_fonts', handler: v2 },
    ])
    expect(serverApiOf(nuxt.options.devServerHandlers[1]!)).toBe('nitro2')
    expect(unusedVariantsOf(nuxt.options.devServerHandlers[1]!)).toEqual([portable])
  })

  it('registers the base path of a named catch-all on a nitro v2 host', () => {
    const nuxt = createMockNuxt('2.11.0')
    const v2 = () => {}
    const portable = () => {}
    runWithNuxtContext(nuxt, () => addDevServerHandler({ route: '/_raw/**:slug', handler: { nitro2: v2, nuxt: portable } }))
    expect(nuxt.options.devServerHandlers).toEqual([
      { route: '/_raw/**:slug', handler: v2 },
      { route: '/_raw', handler: v2 },
    ])
    expect(serverApiOf(nuxt.options.devServerHandlers[1]!)).toBe('nitro2')
    expect(unusedVariantsOf(nuxt.options.devServerHandlers[1]!)).toEqual([portable])
  })

  it('leaves a wildcard route alone where the host router matches the base path', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addDevServerHandler({ route: '/_fonts/**', handler: () => {} }))
    expect(nuxt.options.devServerHandlers.map(handler => handler.route)).toEqual(['/_fonts/**'])
  })

  it('does not add a base route that nitro v2 cannot mount, or that is taken', () => {
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => {
      addDevServerHandler({ route: '/**', handler: () => {} })
      addDevServerHandler({ route: '/_img/:size/**', handler: () => {} })
      addDevServerHandler({ route: '/_icons', method: 'post', handler: () => {} })
      addDevServerHandler({ route: '/_icons/**', method: 'get', handler: () => {} })
    })
    expect(nuxt.options.devServerHandlers.map(handler => handler.route)).toEqual(['/**', '/_img/:size/**', '/_icons', '/_icons/**'])
  })
})

describe('addNitroPlugin', () => {
  it('registers a normalized path', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addNitroPlugin('\\plugins\\test.ts'))
    expect(nuxt.options._serverPlugins).toEqual([{ plugin: '/plugins/test.ts', compatibility: undefined, unused: [] }])
    expect(nuxt.options.nitro.plugins).toBeUndefined()
  })

  it('registers the implementation this host runs, of one per nitro major', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addNitroPlugin({ nitro3: '/plugins/test.ts', nitro2: '/plugins/test.v2.ts' }))
    expect(nuxt.options._serverPlugins).toEqual([
      { plugin: '/plugins/test.ts', compatibility: 'nitro3', unused: ['/plugins/test.v2.ts'] },
    ])
  })

  it.each([
    ['a single path', '/plugins/test.ts'],
    ['one path per nitro major', { nitro3: '/plugins/test.v3.ts', nitro2: '/plugins/test.v2.ts' }],
  ])('is skipped, given %s, under a server that runs no nitro plugin', (_case, plugin) => {
    const report = vi.spyOn(kitDiagnostics, 'NUXT_B8024').mockImplementation(() => ({}) as any)
    const nuxt = createMockNuxt('3.0.1')
    ;(nuxt.options as any).server = { builder: '@nuxt/vite-server' }

    runWithNuxtContext(nuxt, () => addNitroPlugin(plugin))

    expect(nuxt.options._serverPlugins).toEqual([])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ api: 'addNitroPlugin', host: 'nuxt' })
    report.mockRestore()
  })

  it('still registers a handler the server may yet run', () => {
    const nuxt = createMockNuxt('3.0.1')
    ;(nuxt.options as any).server = { builder: '@nuxt/vite-server' }

    runWithNuxtContext(nuxt, () => addServerHandler({ route: '/test', handler: '/handlers/test.ts' }))

    expect(nuxt.options.serverHandlers.map(h => h.handler)).toEqual(['/handlers/test.ts'])
  })

  it('has no portable variant, since there is no portable plugin surface', () => {
    const nuxt = createMockNuxt('3.0.1')
    let error: (Error & { code?: string }) | undefined
    try {
      runWithNuxtContext(nuxt, () => addNitroPlugin({ nuxt: '/plugins/test.ts' } as any))
    } catch (e) {
      error = e as Error
    }
    expect(error?.code).toBe('NUXT_B8025')
    expect(nuxt.options._serverPlugins).toEqual([])
  })

  it('is still reachable under its former name', () => {
    const nuxt = createMockNuxt('3.0.1')
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- the alias is what is under test
    runWithNuxtContext(nuxt, () => addServerPlugin('/plugins/test.ts'))
    expect(nuxt.options._serverPlugins).toEqual([{ plugin: '/plugins/test.ts', compatibility: undefined, unused: [] }])
  })
})

describe('addRendererPlugin', () => {
  const withoutRendererPlugins = (nuxt: Nuxt) => {
    delete (nuxt.options as { _rendererPlugins?: unknown })._rendererPlugins
    return nuxt
  }

  it.each([
    ['nitro v3', '3.0.1', undefined],
    ['nitro v2', '2.11.0', undefined],
    ['@nuxt/vite-server', '3.0.1', '@nuxt/vite-server'],
  ])('registers a renderer plugin on %s', (_case, nitro, builder) => {
    const nuxt = createMockNuxt(nitro)
    if (builder) {
      ;(nuxt.options as any).server = { builder }
    }
    runWithNuxtContext(nuxt, () => addRendererPlugin('\\plugins\\renderer.ts'))
    expect(nuxt.options._rendererPlugins).toEqual([{ plugin: '/plugins/renderer.ts', unused: [] }])
    expect(nuxt.options._serverPlugins).toEqual([])
  })

  it('prefers the `nuxt` variant, and reports the nitro variants as unused', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addRendererPlugin({ nuxt: '/plugins/renderer.ts', nitro3: '/plugins/nitro.v3.ts', nitro2: '/plugins/nitro.v2.ts' }))
    expect(nuxt.options._rendererPlugins).toEqual([{ plugin: '/plugins/renderer.ts', unused: ['/plugins/nitro.v3.ts', '/plugins/nitro.v2.ts'] }])
  })

  it('registers a plugin once', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => {
      addRendererPlugin('/plugins/renderer.ts')
      addRendererPlugin({ nuxt: '/plugins/renderer.ts' })
    })
    expect(nuxt.options._rendererPlugins).toHaveLength(1)
  })

  it('registers a nitro variant as a nitro plugin when there is no `nuxt` variant', () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => addRendererPlugin({ nitro3: '/plugins/nitro.v3.ts' }))
    expect(nuxt.options._rendererPlugins).toEqual([])
    expect(nuxt.options._serverPlugins).toEqual([{ plugin: '/plugins/nitro.v3.ts', compatibility: 'nitro3', unused: [] }])
  })

  it('registers the plugin as a nitro plugin on a nitro host that predates renderer plugins', () => {
    const nuxt = withoutRendererPlugins(createMockNuxt('3.0.1'))
    runWithNuxtContext(nuxt, () => addRendererPlugin('/plugins/renderer.ts'))
    expect(nuxt.options._serverPlugins).toEqual([{ plugin: '/plugins/renderer.ts', compatibility: 'nuxt', unused: [] }])
  })

  it('registers the nitro variant the host prefers on a host that predates renderer plugins', () => {
    const nuxt = withoutRendererPlugins(createMockNuxt('2.11.0'))
    delete (nuxt.options as { _serverPlugins?: unknown })._serverPlugins
    runWithNuxtContext(nuxt, () => addRendererPlugin({ nuxt: '/plugins/renderer.ts', nitro2: '/plugins/nitro.v2.ts' }))
    expect(nuxt.options.nitro.plugins).toEqual(['/plugins/nitro.v2.ts'])
  })

  it('is skipped under a server that predates renderer plugins and runs no nitro plugin', () => {
    const report = vi.spyOn(kitDiagnostics, 'NUXT_B8024').mockImplementation(() => ({}) as any)
    const nuxt = withoutRendererPlugins(createMockNuxt('3.0.1'))
    ;(nuxt.options as any).server = { builder: '@nuxt/vite-server' }

    runWithNuxtContext(nuxt, () => addRendererPlugin('/plugins/renderer.ts'))

    expect(nuxt.options._serverPlugins).toEqual([])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ api: 'addRendererPlugin', host: 'nuxt' })
    report.mockRestore()
  })

  it('is skipped, given only nitro variants, under a server that runs no nitro plugin', () => {
    const report = vi.spyOn(kitDiagnostics, 'NUXT_B8024').mockImplementation(() => ({}) as any)
    const nuxt = createMockNuxt('3.0.1')
    ;(nuxt.options as any).server = { builder: '@nuxt/vite-server' }

    runWithNuxtContext(nuxt, () => addRendererPlugin({ nitro2: '/plugins/nitro.v2.ts' }))

    expect(nuxt.options._rendererPlugins).toEqual([])
    expect(nuxt.options._serverPlugins).toEqual([])
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })
})

describe('addServerImports', () => {
  it('adds imports and directories through `nitro:config`', async () => {
    const nuxt = createMockNuxt('3.0.1')
    runWithNuxtContext(nuxt, () => {
      addServerImports([{ name: 'useThing', from: '/modules/runtime/utils' }])
      addServerImportsDir('/modules/runtime/server/utils')
    })
    const config: { imports?: { imports?: Array<{ name: string }>, dirs?: string[] } } = {}
    await runWithNuxtContext(nuxt, () => nuxt.callHook('nitro:config', config as any))
    expect(config.imports!.imports).toEqual([{ name: 'useThing', from: '/modules/runtime/utils' }])
    expect(config.imports!.dirs).toEqual(['/modules/runtime/server/utils'])
  })

  it('imports from the module the host prefers', async () => {
    const report = vi.spyOn(kitDiagnostics, 'NUXT_B8024').mockImplementation(() => ({}) as any)
    const nuxt = createMockNuxt('2.11.0')
    runWithNuxtContext(nuxt, () => addServerImports([
      { name: 'verify', from: { nuxt: '/runtime/verify.ts', nitro2: '/runtime/verify.v2.ts' } },
      { name: 'unsupported', from: { nitro3: '/runtime/unsupported.ts' } },
    ]))
    const config: { imports?: { imports?: unknown[] } } = {}
    await runWithNuxtContext(nuxt, () => nuxt.callHook('nitro:config', config as any))
    expect(config.imports!.imports).toEqual([{ name: 'verify', from: '/runtime/verify.v2.ts' }])
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })
})

describe('addServerTemplate', () => {
  it('registers a virtual module for the server build', () => {
    const nuxt = createMockNuxt('3.0.1')
    const getContents = () => ''
    runWithNuxtContext(nuxt, () => addServerTemplate({ filename: '#module-template', getContents }))
    expect(nuxt.options._serverTemplates).toEqual({ '#module-template': getContents })
    expect(nuxt.options.nitro.virtual).toBeUndefined()
  })

  it('registers a Nitro virtual module on a host without server templates', () => {
    const nuxt = createMockNuxt('3.0.1')
    delete (nuxt.options as { _serverTemplates?: unknown })._serverTemplates
    const getContents = () => ''
    runWithNuxtContext(nuxt, () => addServerTemplate({ filename: '#module-template', getContents }))
    expect(nuxt.options.nitro.virtual).toEqual({ '#module-template': getContents })
  })
})

describe('module-level nitro compatibility', () => {
  async function installTestModule (nuxt: Nuxt, nitro?: string) {
    const testModule = defineNuxtModule({
      meta: { name: `test-nitro-compat-${nitro ?? 'default'}-${(nuxt as any)._nitro?.meta.version}`, compatibility: nitro ? { nitro } : undefined },
      setup () {
        addServerHandler({ route: '/test', handler: '/handlers/test.ts' })
      },
    })
    await runWithNuxtContext(nuxt, () => testModule({}, nuxt))
  }

  it('is a requirement check only and does not declare the module registrations', async () => {
    const nuxt = createMockNuxt('3.0.1')
    await installTestModule(nuxt, '^3.0.0')
    expect(nuxt.options.serverHandlers).toEqual([
      { method: undefined, route: '/test', handler: '/handlers/test.ts' },
    ])
  })

  it('disables modules declaring an unsatisfied nitro constraint', async () => {
    const nuxt = createMockNuxt('2.11.0')
    await installTestModule(nuxt, '^3.0.0')
    expect(nuxt.options.serverHandlers).toEqual([])
  })
})

describe('resolveServerVariant', () => {
  it('returns the variant the host prefers', () => {
    const variants = { nuxt: '/runtime/server.ts', nitro2: '/runtime/server.v2.ts' }
    expect(runWithNuxtContext(createMockNuxt('3.0.1'), () => resolveServerVariant(variants))).toBe('/runtime/server.ts')
    expect(runWithNuxtContext(createMockNuxt('2.11.0'), () => resolveServerVariant(variants))).toBe('/runtime/server.v2.ts')
  })

  it('returns the portable variant under a server builder that is not nitro', () => {
    const nuxt = createMockNuxt('2.11.0')
    ;(nuxt.options as any).server = { builder: '@nuxt/vite-server' }
    expect(runWithNuxtContext(nuxt, () => resolveServerVariant({ nuxt: 'a', nitro2: 'b' }))).toBe('a')
  })

  it('reports and returns `undefined` when the host runs none of the variants', () => {
    const report = vi.spyOn(kitDiagnostics, 'NUXT_B8024').mockImplementation(() => ({}) as any)
    expect(runWithNuxtContext(createMockNuxt('2.11.0'), () => resolveServerVariant({ nitro3: 'a' }))).toBeUndefined()
    expect(report.mock.calls[0]![0]).toMatchObject({ api: 'resolveServerVariant', declared: 'nitro3' })
    report.mockRestore()
  })
})

describe('addServerRouteMetadata and extendServerRoutes', () => {
  function sampleRoutes (): ServerRouteInfo[] {
    return [
      {
        segments: [{ type: 'static', value: '/api/articles' }],
        routes: ['/api/articles'],
        handlers: { get: ['/s/articles.get.ts'], post: ['/s/articles.post.ts'] },
      },
      {
        segments: [{ type: 'static', value: '/api/users' }, { type: 'dynamic' }],
        routes: ['/api/users/:id'],
        handlers: { default: ['/s/users/[id].ts'] },
      },
      {
        segments: [{ type: 'static', value: '/api/posts' }, { type: 'dynamic' }],
        routes: ['/api/posts/:id?'],
        handlers: { post: ['/s/posts/[[id]].post.ts'] },
      },
      {
        segments: [{ type: 'static', value: '/files' }, { type: 'wildcard' }],
        routes: ['/files/**'],
        handlers: { get: ['/s/files/[...path].get.ts'] },
      },
    ]
  }

  it('attaches custom metadata and conditional imports to matching discovered routes', async () => {
    const nuxt = createMockNuxt('3.0.1')
    const routes = sampleRoutes()
    const context = { imports: [] as string[] }

    runWithNuxtContext(nuxt, () => {
      addServerRouteMetadata([
        {
          route: '/api/articles',
          method: 'POST',
          metadata: { invalidates: 'readonly [\'articles\']' } as ServerRouteMetadata,
          imports: ['import type { CacheKey } from \'#cache/types\''],
        },
        {
          route: '/api/users/:userId',
          method: 'post',
          metadata: { invalidates: 'CacheKey' } as ServerRouteMetadata,
          imports: ['import type { CacheKey } from \'#cache/types\''],
        },
        {
          route: '/api/missing',
          method: 'get',
          metadata: { invalidates: 'readonly [\'missing\']' } as ServerRouteMetadata,
          imports: ['import type { UnusedType } from \'#cache/unused\''],
        },
      ])
    })

    await nuxt.callHook('server:routes:resolved', routes, context)

    expect(routes[0]!.metadata).toEqual({ post: { invalidates: 'readonly [\'articles\']' } })
    expect(routes[1]!.metadata).toEqual({ post: { invalidates: 'CacheKey' } })
    expect(routes).toHaveLength(4)
    expect(context.imports).toEqual(['import type { CacheKey } from \'#cache/types\''])
  })

  it('attaches metadata to all existing handlers when method is omitted and skips unserved methods', async () => {
    const nuxt = createMockNuxt('3.0.1')
    const routes = sampleRoutes()
    const context = { imports: [] as string[] }

    runWithNuxtContext(nuxt, () => {
      addServerRouteMetadata([
        {
          route: '/api/articles',
          metadata: { cachePolicy: '{ scope: \'public\' }' } as ServerRouteMetadata,
        },
        {
          route: '/api/posts/:id?',
          method: 'post',
          metadata: { invalidates: 'readonly [\'posts\']' } as ServerRouteMetadata,
        },
        {
          route: '/files/**',
          method: 'delete',
          metadata: { invalidates: 'readonly [\'files\']' } as ServerRouteMetadata,
          imports: ['import type { UnusedDelete } from \'#cache/unused\''],
        },
      ])
    })

    await nuxt.callHook('server:routes:resolved', routes, context)

    expect(routes[0]!.metadata).toEqual({
      get: { cachePolicy: '{ scope: \'public\' }' },
      post: { cachePolicy: '{ scope: \'public\' }' },
    })
    expect(routes[2]!.metadata).toEqual({ post: { invalidates: 'readonly [\'posts\']' } })
    expect(routes[3]!.metadata).toBeUndefined()
    expect(context.imports).toEqual([])
  })

  it('exposes resolved routes and imports to extendServerRoutes callbacks', async () => {
    const nuxt = createMockNuxt('3.0.1')
    const routes = sampleRoutes()
    const context = { imports: [] as string[] }

    runWithNuxtContext(nuxt, () => {
      extendServerRoutes((resolved, ctx) => {
        for (const route of resolved) {
          if (route.handlers.post) {
            route.metadata ||= {}
            route.metadata.post = { invalidates: 'CustomTag' } as ServerRouteMetadata
          }
        }
        ctx.imports.push('import type { CustomTag } from \'#cache/custom\'')
      })
    })

    await nuxt.callHook('server:routes:resolved', routes, context)

    expect(routes[0]!.metadata).toEqual({ post: { invalidates: 'CustomTag' } })
    expect(routes[2]!.metadata).toEqual({ post: { invalidates: 'CustomTag' } })
    expect(context.imports).toEqual(['import type { CustomTag } from \'#cache/custom\''])
  })

  it('ignores built-in endpoint metadata fields and does not attach to unserved metadata keys', async () => {
    const nuxt = createMockNuxt('3.0.1')
    const routes = sampleRoutes()
    routes[0]!.metadata = { delete: { cachePolicy: '\'stale\'' } as ServerRouteMetadata }
    const context = { imports: [] as string[] }

    runWithNuxtContext(nuxt, () => {
      addServerRouteMetadata([
        {
          route: '/api/articles',
          metadata: {
            response: 'Overwritten',
            body: 'Overwritten',
            query: 'Overwritten',
            headers: 'Overwritten',
            errorResponse: 'Overwritten',
            ambiguousResponse: 'Overwritten',
            responseHeaders: 'Overwritten',
            invalidates: 'readonly [\'articles\']',
          } as ServerRouteMetadata,
        },
      ])
    })

    await nuxt.callHook('server:routes:resolved', routes, context)

    expect(routes[0]!.metadata).toEqual({
      get: { invalidates: 'readonly [\'articles\']' },
      post: { invalidates: 'readonly [\'articles\']' },
      delete: { cachePolicy: '\'stale\'' },
    })
  })
})
