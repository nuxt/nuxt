import { readFileSync, readdirSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import type { NuxtServerBuildRuntime } from '@nuxt/schema/internal'

import { configDiagnostics } from '../src/diagnostics/config.ts'
import { SERVER_RUNTIME_VERSION, getPreloadModuleKey, getRendererConfig, getRendererDefines, getServerRuntime } from '../src/internal/renderer.ts'
import { createServerBuild } from '../src/internal/server-build.ts'

function withServerRuntime (instance: Nuxt, runtime: Partial<NuxtServerBuildRuntime>): Nuxt {
  instance.serverBuild = createServerBuild(instance.options)
  Object.assign(instance.serverBuild.runtime, runtime)
  return instance
}

function nuxt (options: Record<string, any> = {}): Nuxt {
  const { buildOutputs, vfs = {}, ...rest } = options
  return {
    _version: '5.0.0',
    buildOutputs,
    vfs,
    options: {
      dev: false,
      ssr: true,
      appId: 'nuxt-app',
      app: {
        head: { title: 'app' },
        rootTag: 'div',
        rootAttrs: { id: '__nuxt' },
        teleportTag: 'div',
        teleportAttrs: { id: 'teleports' },
        spaLoaderTag: 'div',
        spaLoaderAttrs: { id: '__nuxt-loader' },
      },
      experimental: {},
      features: {},
      future: {},
      unhead: {},
      ...rest,
    },
  } as unknown as Nuxt
}

function exportedNames (code: string) {
  return code.split('\n').flatMap((line) => {
    const declared = /^export const (\w+)/.exec(line)
    if (declared) { return [declared[1]!] }
    const reExported = /^export \{ (.+) \} from/.exec(line)
    return reExported ? reExported[1]!.split(',').map(name => name.trim().split(' as ').pop()!) : []
  })
}

describe('getRendererConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    [undefined, 'undefined'],
    ['abc', 'undefined'],
    ['0', '0'],
    ['1700000000', '1700000000000'],
  ])('inlines a `SOURCE_DATE_EPOCH` of %j as %s', (value, expected) => {
    vi.stubEnv('SOURCE_DATE_EPOCH', value)
    expect(getRendererConfig({}, nuxt()).split('\n')).toContain(`export const NUXT_SOURCE_DATE_EPOCH = ${expected}`)
  })

  it('provides every constant the renderer reads', () => {
    const stub = readFileSync(new URL('../../nuxt/src/runtime/server/renderer-config.ts', import.meta.url), 'utf-8')
    const expected = [...stub.matchAll(/^export const (\w+)/gm)].map(match => match[1])

    const experimental = expected.includes('NUXT_JSON_PAYLOADS') ? { renderJsonPayloads: true } : {}

    expect(exportedNames(getRendererConfig({}, nuxt({ experimental }))).sort()).toEqual(expected.sort())
  })

  it('derives what it can from the resolved configuration', () => {
    const code = getRendererConfig({}, nuxt({
      ssr: false,
      features: { inlineStyles: true, noScripts: 'production' },
      experimental: { payloadExtraction: true, spaLoadingTemplateLocation: 'body', speculationRules: false },
    }))

    expect(code).toContain('export const NUXT_NO_SSR = true')
    expect(code).toContain('export const NUXT_INLINE_STYLES = true')
    expect(code).toContain('export const NUXT_NO_SCRIPTS_PROD = true')
    expect(code).toContain('export const NUXT_SPECULATION_RULES = false')
    expect(code).toContain('export const NUXT_PAYLOAD_INLINE = false')
    expect(code).toContain('export const spaLoadingTemplateOutside = true')
    expect(code).toContain('export const appRootAttrs = {"id":"__nuxt"}')

    expect(getRendererConfig({}, nuxt({ experimental: { speculationRules: true } }))).toContain('export const NUXT_SPECULATION_RULES = true')
  })

  it('renders the tags that are left out of the client bundle with `app.head`', () => {
    const code = getRendererConfig({}, nuxt({ _serverHead: { script: [{ innerHTML: 'a()' }] } }))

    expect(code).toContain('export const appHead = {"title":"app","script":[{"innerHTML":"a()"}]}')
  })

  it('provides `NUXT_JSON_PAYLOADS` to a host that can render JS payloads', () => {
    expect(exportedNames(getRendererConfig({}, nuxt()))).not.toContain('NUXT_JSON_PAYLOADS')
    expect(getRendererConfig({}, nuxt({ experimental: { renderJsonPayloads: false } }))).toContain('export const NUXT_JSON_PAYLOADS = false')
    expect(getRendererConfig({}, nuxt({ experimental: { renderJsonPayloads: true } }))).toContain('export const NUXT_JSON_PAYLOADS = true')
  })

  it('provides `PARSE_ERROR_DATA` to a host that can stringify `error.data`', () => {
    expect(exportedNames(getRendererConfig({}, nuxt()))).not.toContain('PARSE_ERROR_DATA')
    expect(getRendererConfig({}, nuxt({ experimental: { parseErrorData: false } }))).toContain('export const PARSE_ERROR_DATA = false')
    expect(getRendererConfig({}, nuxt({ experimental: { parseErrorData: true } }))).toContain('export const PARSE_ERROR_DATA = true')
  })

  it('only lets a Nuxt 4 host turn inline error rendering off', () => {
    expect(getRendererConfig({}, nuxt())).toContain('export const NUXT_INLINE_ERROR_RENDERING = true')
    expect(getRendererConfig({}, nuxt({ experimental: { inlineErrorRendering: false } }))).toContain('export const NUXT_INLINE_ERROR_RENDERING = true')
    expect(getRendererConfig({}, { ...nuxt(), _version: '4.0.0' })).toContain('export const NUXT_INLINE_ERROR_RENDERING = true')
    expect(getRendererConfig({}, { ...nuxt({ experimental: { inlineErrorRendering: false } }), _version: '4.0.0' })).toContain('export const NUXT_INLINE_ERROR_RENDERING = false')
  })

  it('defaults the constants a server builder resolves for itself, and takes overrides', () => {
    const code = getRendererConfig({ overrides: { componentIslands: 'true', spaTemplate: '"<span/>"' } }, nuxt())

    expect(code).toContain('export const NUXT_PAGE_MATCHER = undefined')
    expect(code).toContain('export const NUXT_EARLY_404 = false')
    expect(code).toContain('export const componentIslands = true')
    expect(code).toContain('export const spaTemplate = "<span/>"')
  })

  it('lists the layouts and route components the client may preload by their manifest ids', () => {
    const withApp = (options: Record<string, any>, clientChunks?: { module: boolean, crossOrigin: boolean }) => Object.assign(nuxt({ srcDir: '/root/app', ...options }), {
      serverBuild: { input: { clientChunks } },
      apps: {
        default: {
          layouts: { default: { name: 'default', file: '/root/app/layouts/default.vue' }, shared: { name: 'shared', file: '/root/layer/layouts/shared.vue' } },
          pages: [
            { path: '/', file: '/root/app/pages/index.vue', children: [{ path: 'child', file: '/root/app/pages/index/child.vue' }] },
            { path: '/sync', file: '/root/app/pages/sync.vue', _sync: true },
            { path: '/server', file: '/root/app/pages/server.vue', mode: 'server' },
            { path: '/custom' },
          ],
        },
      },
    }) as Nuxt

    const key = (file: string) => getPreloadModuleKey('/root/app', file)
    const enabled = { experimental: { routeChunkHints: true } }
    expect(getRendererConfig({}, withApp(enabled, { module: true, crossOrigin: true }))).toContain(
      `export const NUXT_PRELOAD_MODULES = ${JSON.stringify({
        layouts: { default: 'layouts/default.vue', shared: '../layer/layouts/shared.vue' },
        pages: {
          [key('/root/app/pages/index.vue')]: 'pages/index.vue',
          [key('/root/app/pages/index/child.vue')]: 'pages/index/child.vue',
        },
        moduleScripts: true,
        crossOrigin: true,
      })}`,
    )
    expect(getRendererConfig({}, withApp(enabled, { module: false, crossOrigin: false }))).toContain('"moduleScripts":false,"crossOrigin":false')
    const report = vi.spyOn(configDiagnostics, 'NUXT_B5039').mockImplementation(() => ({}) as any)
    const undeclared = withApp(enabled)
    expect(getRendererConfig({}, undeclared)).toContain('export const NUXT_PRELOAD_MODULES = undefined')
    getRendererConfig({}, undeclared)
    expect(getRendererConfig({}, withApp({ dev: true, ...enabled }, { module: true, crossOrigin: true }))).toContain('export const NUXT_PRELOAD_MODULES = undefined')
    expect(getRendererConfig({}, withApp({}, { module: true, crossOrigin: true }))).toContain('export const NUXT_PRELOAD_MODULES = undefined')
    getRendererConfig({}, withApp({ dev: true, ...enabled }))
    getRendererConfig({}, withApp({}))
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })

  it('re-exports the head module templates rather than inlining their values', () => {
    const code = getRendererConfig({}, nuxt())

    expect(code).toContain(`export { default as unheadOptions } from "#build/unhead-options.mjs"`)
    expect(code).toContain(`export { appComponentHead, iifeChunkFileName, renderSSRHeadOptions } from "#build/unhead.config.mjs"`)

    expect(getRendererConfig({ unheadOptions: '#custom', headConfig: '#custom-config' }, nuxt())).toContain(`from "#custom-config"`)
  })

  it('compiles a policy that allows the inline tags of the SPA loading template', async () => {
    const { resolveCsp } = await import('../../nuxt/src/config/resolve/csp.ts')
    const code = (csp: unknown) => getRendererConfig({ overrides: { spaTemplate: JSON.stringify('<script>start()</script>') } }, nuxt({ csp: resolveCsp(csp) }))

    expect(code(false)).toContain('export const NUXT_CSP = false\nexport const NUXT_CSP_POLICY = undefined\n')
    expect(code(true)).toContain('export const NUXT_CSP = true\n')
    expect(code(true)).toMatch(/NUXT_CSP_POLICY = \{.*"nonce":"[^"]*'strict-dynamic' 'sha256-/)
  })

  it('accepts an SPA loading template that is an expression', () => {
    expect(getRendererConfig({ overrides: { spaTemplate: 'loadTemplate()' } }, nuxt())).toContain('export const spaTemplate = loadTemplate()\n')
  })
})

describe('getServerRuntime', () => {
  const runtimeDir = new URL('../../nuxt/src/runtime/server/', import.meta.url)

  function buildOutputs () {
    return {
      serverEntry: () => 'export default {}',
      ssrStyles: () => 'export default {}',
      clientManifest: () => 'export default {}',
      clientPrecomputed: () => 'export default undefined',
      entryChunkName: () => 'export const entryFileName = undefined',
      entryIds: () => 'export default []',
    }
  }

  it('provides a module for every stub a builder must replace', () => {
    // every module at the root of the server runtime tree is a stub whose real body only
    // the build knows, so each one must be in the record for a builder to find it. Not
    // `server-default`, which is how a builder reaches the shipped `nuxt/server` bodies.
    const stubs = readdirSync(runtimeDir, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && entry.name !== 'server-default.ts')
      .map(entry => `nuxt/internal/${entry.name.replace(/\.ts$/, '')}`)

    const { modules } = getServerRuntime({}, nuxt({ buildOutputs: buildOutputs() }))

    expect(Object.keys(modules).sort()).toEqual([...stubs, 'nuxt/internal/dev-error', 'nuxt/server'].sort())
  })

  it('backs `nuxt/server` with the shipped implementations, and with a builder\'s where it supplies them', async () => {
    const withoutDelegate = nuxt({ buildOutputs: buildOutputs() })
    const shipped = await getServerRuntime({}, withoutDelegate).modules['nuxt/server']!.code()
    expect(shipped).toMatch(/^export \* from "\S+server[/\\]index\.ts"$/)

    const withDelegate = withServerRuntime(nuxt({ buildOutputs: buildOutputs() }), { server: '/delegate.mjs' })
    expect(await getServerRuntime({}, withDelegate).modules['nuxt/server']!.code()).toBe('export * from "/delegate.mjs"')
  })

  it('backs `nuxt/internal/dev-error` with the shipped module in development only', async () => {
    const dev = nuxt({ buildOutputs: buildOutputs() })
    dev.options.dev = true
    expect(await getServerRuntime({}, dev).modules['nuxt/internal/dev-error']!.code()).toMatch(/^export \* from "\S+dev-error[/\\]index\.ts"$/)
    expect(await getServerRuntime({}, nuxt({ buildOutputs: buildOutputs() })).modules['nuxt/internal/dev-error']!.code()).toBe('export {}')
  })

  it('reads runtime configuration from the module the server builder provides it in', async () => {
    const instance = withServerRuntime(nuxt({ buildOutputs: buildOutputs() }), { runtimeConfig: '#my-server/config' })

    expect(await getServerRuntime({}, instance).modules['nuxt/internal/server-runtime-config']!.code())
      .toBe('export { useRuntimeConfig } from "#my-server/config"')
  })

  it('reads the app config from the app build, without the part only the Vue app runs', async () => {
    const template = [
      'const inlineConfig = {}',
      '/** client **/',
      'import { _replaceAppConfig } from \'#app/config\'',
      '/** client-end **/',
      'export default inlineConfig',
    ].join('\n')
    const instance = nuxt({ buildOutputs: buildOutputs(), vfs: { '#build/app.config.mjs': template } })

    const code = await getServerRuntime({}, instance).modules['nuxt/internal/server-app-config']!.code()
    expect(code).toContain('export default inlineConfig')
    expect(code).not.toContain('#app/config')
    expect(await getServerRuntime({}, nuxt({ buildOutputs: buildOutputs() })).modules['nuxt/internal/server-app-config']!.code()).toBe('export default {}')
  })

  it('reads each module body lazily, and names the build output backing it', async () => {
    const outputs = buildOutputs()
    let manifest = 'export default {}'
    outputs.clientManifest = () => manifest

    const { modules, version, entry } = getServerRuntime({}, nuxt({ buildOutputs: outputs }))

    expect(version).toBe(SERVER_RUNTIME_VERSION)
    expect(entry).toBe('nuxt/internal/renderer')

    manifest = 'export default { entry: {} }'
    expect(await modules['nuxt/internal/manifest']!.code()).toBe(manifest)
    expect(modules['nuxt/internal/manifest']!.output).toBe('clientManifest')
    expect(modules['nuxt/internal/renderer-config']!.output).toBeUndefined()
  })

  it('provides the modules registered with `addServerTemplate()`', async () => {
    const { modules } = getServerRuntime({}, nuxt({
      buildOutputs: buildOutputs(),
      _serverTemplates: {
        '#string': 'export const a = 1',
        '#sync': () => 'export const b = 2',
        '#async': () => Promise.resolve('export const c = 3'),
        'nuxt/internal/styles': 'export default { replaced: true }',
      },
    }))

    expect(await modules['#string']!.code()).toBe('export const a = 1')
    expect(await modules['#sync']!.code()).toBe('export const b = 2')
    expect(await modules['#async']!.code()).toBe('export const c = 3')
    expect(modules['#string']!.output).toBeUndefined()
    expect(await modules['nuxt/internal/styles']!.code()).toBe('export default { replaced: true }')
  })

  it('resolves the renderer config overrides each time the module is read', async () => {
    let template = '""'
    const { modules } = getServerRuntime({ overrides: () => ({ spaTemplate: template }) }, nuxt({ buildOutputs: buildOutputs() }))

    template = '"<span/>"'
    expect(await modules['nuxt/internal/renderer-config']!.code()).toContain('export const spaTemplate = "<span/>"')
  })

  it('folds the renderer against the phase the bundle renders in', () => {
    expect(getServerRuntime({ phase: 'prerender' }, nuxt({ buildOutputs: buildOutputs() })).defines).toMatchObject({
      'import.meta.prerender': 'true',
    })
  })
})

describe('getPreloadModuleKey', () => {
  it('keys a route component by a digest, not its source path', () => {
    const key = getPreloadModuleKey('/root/app', '/root/node_modules/private-layer/pages/admin.vue')
    expect(key).toMatch(/^[\w-]{10}$/)
    expect(getPreloadModuleKey('/ci/app', '/ci/node_modules/private-layer/pages/admin.vue')).toBe(key)
  })
})

describe('getRendererDefines', () => {
  it('folds the renderer against the phase it is built for', () => {
    expect(getRendererDefines('server', nuxt())).toMatchObject({
      'import.meta.dev': 'false',
      'import.meta.server': 'true',
      'import.meta.client': 'false',
      'import.meta.prerender': 'false',
    })
    expect(getRendererDefines('prerender', nuxt({ dev: true }))).toMatchObject({
      'import.meta.dev': 'true',
      'import.meta.prerender': 'true',
    })
  })
})
