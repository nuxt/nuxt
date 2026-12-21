import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Component, Nuxt } from '@nuxt/schema'

import { indexComponents, scanSfcSource } from '../src/islands-v2/plugins/scan.ts'
import { IslandsV2Plugins } from '../src/islands-v2/plugins/index.ts'
import { type IslandsV2Registry, genClientManifest, islandsV2ManifestPlugin, pruneTargets } from '../src/islands-v2/plugins/manifest.ts'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('islands v2 scanner', () => {
  it('resolves local camelCase imports before auto-imported PascalCase components', async () => {
    const registerTarget = vi.fn()
    await scanSfcSource(`
<script setup>
import myCounter from './LocalCounter.vue'
</script>
<template><my-counter v-load-client /></template>
`, '/app/Island.server.vue', {
      root: '/app',
      additionalImports: new Map([
        ['MyCounter', { path: '/app/GlobalCounter.vue', export: 'default' }],
      ]),
      serverOnlyFiles: new Set(),
      registerTarget,
      warn: vi.fn(),
    })

    expect(registerTarget).toHaveBeenCalledWith(
      '/app/Island.server.vue',
      'my-counter',
      { path: '/app/LocalCounter.vue', export: 'default' },
    )
  })

  it.each([
    ['a camelCase setup binding before a PascalCase one', `<script setup>
import MyCounter from './B.vue'
import myCounter from './A.vue'
</script>
<template><my-counter v-load-client /></template>`, 'my-counter'],
    ['an Options API registration over an import of the same name', `<script>
import Counter from './B.vue'
import Actual from './A.vue'
export default { components: { Counter: Actual } }
</script>
<template><Counter v-load-client /></template>`, 'Counter'],
  ])('resolves %s, as Vue does', async (_, source, tag) => {
    const registerTarget = vi.fn()
    await scanSfcSource(source, '/app/Island.server.vue', {
      root: '/app',
      additionalImports: new Map(),
      serverOnlyFiles: new Set(),
      resolveImport: (id: string) => Promise.resolve(join('/app', id)),
      registerTarget,
      warn: vi.fn(),
    })
    expect(registerTarget).toHaveBeenCalledWith('/app/Island.server.vue', tag, expect.objectContaining({ path: '/app/A.vue' }))
  })

  it('resolves a tag in a normal <script> to the component Vue renders, not an unregistered import of that name', async () => {
    const registerTarget = vi.fn()
    await scanSfcSource(`<script>
import Counter from './secret-helper.ts'
export default { setup: () => ({ count: Counter() }) }
</script>
<template><Counter v-load-client /></template>`, '/app/Island.server.vue', {
      root: '/app',
      additionalImports: new Map([['Counter', { path: '/app/components/Counter.vue', export: 'default' }]]),
      serverOnlyFiles: new Set(),
      resolveImport: (id: string) => Promise.resolve(join('/app', id)),
      registerTarget,
      warn: vi.fn(),
    })
    expect(registerTarget).toHaveBeenCalledTimes(1)
    expect(registerTarget).toHaveBeenCalledWith('/app/Island.server.vue', 'Counter', expect.objectContaining({ path: '/app/components/Counter.vue' }))
  })

  it.each([
    ['a default-exported const', 'const options = defineComponent({ components: { Counter } })\nexport default options'],
    ['an exported const', 'export const options = { components: { Counter } }\nexport default options'],
    ['a const alias', 'const base = { components: { Counter } }\nconst options = base\nexport default options'],
    ['a const whose name a function parameter shadows', 'const options = { components: { Counter } }\nfunction label (options) { return options.label }\nexport default options'],
    ['a const whose name a function body const shadows', 'const options = { components: { Counter } }\nfunction label () { const options = { label: 1 }\n return options.label }\nexport default options'],
  ])('reads the components registered by %s in a normal <script>', async (_, body) => {
    const registerTarget = vi.fn()
    await scanSfcSource(`<script>\nimport Counter from './A.vue'\n${body}\n</script>\n<template><Counter v-load-client /></template>`, '/app/Island.server.vue', {
      root: '/app',
      additionalImports: new Map(),
      serverOnlyFiles: new Set(),
      resolveImport: (id: string) => Promise.resolve(join('/app', id)),
      registerTarget,
      warn: vi.fn(),
    })
    expect(registerTarget).toHaveBeenCalledWith('/app/Island.server.vue', 'Counter', expect.objectContaining({ path: '/app/A.vue' }))
  })

  it.each([
    ['directly', 'options.components.Counter = Actual'],
    ['from a default parameter of a function with a same-named variable', 'function mutate (value = (options.components.Counter = Actual)) { var options }\nmutate()'],
  ])('takes no registrations from options the module changes after declaring them, %s', async (_, change) => {
    const registerTarget = vi.fn()
    await scanSfcSource(`<script>\nimport Counter from './A.vue'\nimport Actual from './B.vue'\nconst options = { components: { Counter } }\n${change}\nexport default options\n</script>\n<template><Counter v-load-client /></template>`, '/app/Island.server.vue', {
      root: '/app',
      additionalImports: new Map(),
      serverOnlyFiles: new Set(),
      resolveImport: (id: string) => Promise.resolve(join('/app', id)),
      registerTarget,
      warn: vi.fn(),
    })
    expect(registerTarget).not.toHaveBeenCalled()
  })

  it('resolves #components imports to component targets, preserves mount, and rejects server-only targets', async () => {
    const components: Component[] = [
      { pascalName: 'Paired', kebabName: 'paired', filePath: '/app/Paired.server.vue', mode: 'server', export: 'default' } as Component,
      { pascalName: 'Paired', kebabName: 'paired', filePath: '/app/Paired.client.vue', mode: 'client', export: 'default' } as Component,
      { pascalName: 'OnlyServer', kebabName: 'only-server', filePath: '/app/OnlyServer.server.vue', mode: 'server', export: 'default' } as Component,
    ]
    const indexed = indexComponents(components)
    const registerTarget = vi.fn()
    const warn = vi.fn()

    await scanSfcSource(`
<script setup>
import { Paired as AliasedPaired, OnlyServer } from '#components'
</script>
<template>
  <AliasedPaired v-load-client />
  <OnlyServer v-load-client />
</template>
`, '/app/Island.server.vue', {
      root: '/app',
      ...indexed,
      resolveImport: vi.fn(() => Promise.resolve('/app/.nuxt/components.mjs')),
      registerTarget,
      warn,
    })

    expect(registerTarget).toHaveBeenCalledTimes(1)
    expect(registerTarget).toHaveBeenCalledWith(
      '/app/Island.server.vue',
      'AliasedPaired',
      { path: '/app/Paired.client.vue', export: 'default', mount: true },
    )
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('NUXT_B3018'), expect.any(Function))
  })

  it('treats files registered with non-server mode as client-loadable even if also registered as server or island', () => {
    const indexed = indexComponents([
      { pascalName: 'Shared', kebabName: 'shared', filePath: '/app/Shared.vue', mode: 'server', export: 'default' } as Component,
      { pascalName: 'Shared', kebabName: 'shared', filePath: '/app/Shared.vue', mode: 'all', export: 'default' } as Component,
      { pascalName: 'IslandAll', kebabName: 'island-all', filePath: '/app/IslandAll.vue', mode: 'all', island: true, export: 'default' } as Component,
      { pascalName: 'StrictServer', kebabName: 'strict-server', filePath: '/app/StrictServer.server.vue', mode: 'server', export: 'default' } as Component,
    ])

    expect(indexed.serverOnlyFiles.has('/app/Shared.vue')).toBe(false)
    expect(indexed.serverOnlyFiles.has('/app/IslandAll.vue')).toBe(false)
    expect(indexed.serverOnlyFiles.has('/app/StrictServer.server.vue')).toBe(true)
  })

  it('scans server components registered outside layer app directories in production builds', async () => {
    const root = await mkdtemp(join(tmpdir(), 'islands-v2-scan-'))
    tempDirs.push(root)
    const appDir = join(root, 'app')
    const sharedDir = join(root, 'shared')
    await mkdir(appDir, { recursive: true })
    await mkdir(sharedDir, { recursive: true })

    const counterFile = join(sharedDir, 'Counter.vue')
    const serverFile = join(sharedDir, 'External.server.vue')
    await writeFile(counterFile, '<template><button>inc</button></template>')
    await writeFile(serverFile, '<template><Counter v-load-client /></template>')

    const nuxt = {
      options: {
        dev: false,
        rootDir: root,
        srcDir: appDir,
        experimental: { componentIslands: 'v2' },
        _layers: [{ cwd: root, config: { rootDir: root, srcDir: appDir } }],
        app: { buildAssetsDir: '/_nuxt/' },
        ignore: [],
      },
      apps: {
        default: {
          components: [
            { pascalName: 'Counter', kebabName: 'counter', filePath: counterFile, mode: 'all', export: 'default' },
            { pascalName: 'External', kebabName: 'external', filePath: serverFile, mode: 'server', export: 'default' },
          ],
        },
      },
      hook: vi.fn(),
      runWithContext: (fn: () => unknown) => fn(),
    } as unknown as Nuxt

    const plugins = IslandsV2Plugins(nuxt)
    const scanPlugin = plugins.find(p => p.name === 'nuxt:islands-v2-scan')!
    const manifestPlugin = plugins.find(p => p.name === 'nuxt:islands-v2-manifest')!

    ;(scanPlugin.configResolved as (c: any) => void)({ root, command: 'build' })
    await (scanPlugin.buildStart as () => Promise<void>).call({ resolve: vi.fn() })

    const clientCode = await (manifestPlugin.load as (id: string) => Promise<string>).call(
      { environment: { config: { consumer: 'client' } } },
      '\0nuxt:islands-v2-manifest',
    )
    expect(clientCode).toContain(JSON.stringify(counterFile))
  })

  it('prunes targets that no scanned SFC uses any more', () => {
    const registry: IslandsV2Registry = {
      targets: new Map([['/app/A.vue', '/A.vue'], ['/app/B.vue', '/B.vue']]),
      components: new Map([['/app/Island.server.vue', new Map([['A', { chunk: '/A.vue', exportName: 'default' }]])]]),
    }
    expect(pruneTargets(registry)).toBe(true)
    expect([...registry.targets.keys()]).toEqual(['/app/A.vue'])
    expect(pruneTargets(registry)).toBe(false)
  })

  it('keeps the dev manifest table of the first evaluation up to date across HMR updates', () => {
    // The test build replaces `import.meta.hot` in the generated code with `globalThis.__TEST_HOT__`.
    const hot = { data: {} as Record<string, unknown>, accept: vi.fn() }
    vi.stubGlobal('__TEST_HOT__', hot)
    const evaluate = (targets: [string, string][]) => {
      const code = genClientManifest({ targets: new Map(targets), components: new Map() }, true)
        .replace(/^import .*$/m, '')
        .replace('export const importFn =', 'exports.importFn =')
      const exports: { importFn?: (src: string) => boolean } = {}
      new Function('exports', '__createImportFn', code)(exports, (table: Record<string, unknown>) => (src: string) => Object.hasOwn(table, src))
      return exports.importFn!
    }
    const first = evaluate([['/app/A.vue', '/A.vue']])
    expect(first('/A.vue')).toBe(true)
    evaluate([['/app/A.vue', '/A.vue'], ['/app/B.vue', '/B.vue']])
    evaluate([['/app/B.vue', '/B.vue'], ['/app/C.vue', '/C.vue']])
    expect(['/A.vue', '/B.vue', '/C.vue'].map(first)).toEqual([false, true, true])
    expect(hot.accept).toHaveBeenCalledTimes(3)
    vi.unstubAllGlobals()
  })

  it('pushes a client HMR update and emits a self-accepting manifest in dev when targets change', async () => {
    const registry: IslandsV2Registry = { targets: new Map([['/app/Counter.vue', '/Counter.vue']]), components: new Map() }
    const plugin = islandsV2ManifestPlugin(registry)

    const clientMod = { id: '\0nuxt:islands-v2-manifest', url: '/@id/__x00__nuxt:islands-v2-manifest' }
    const serverMod = { id: '\0nuxt:islands-v2-manifest', url: '/@id/__x00__nuxt:islands-v2-manifest' }
    const clientInvalidate = vi.fn()
    const serverInvalidate = vi.fn()
    const clientSend = vi.fn()
    const serverSend = vi.fn()

    ;(plugin.configureServer as (s: any) => void)({
      environments: {
        client: {
          config: { consumer: 'client' },
          moduleGraph: { getModuleById: () => clientMod, invalidateModule: clientInvalidate },
          hot: { send: clientSend },
        },
        ssr: {
          config: { consumer: 'server' },
          moduleGraph: { getModuleById: () => serverMod, invalidateModule: serverInvalidate },
          hot: { send: serverSend },
        },
      },
    })

    registry.invalidate?.()
    expect(clientInvalidate).toHaveBeenCalledWith(clientMod)
    expect(serverInvalidate).toHaveBeenCalledWith(serverMod)
    expect(clientSend).toHaveBeenCalledWith({
      type: 'update',
      updates: [expect.objectContaining({ type: 'js-update', path: clientMod.url, acceptedPath: clientMod.url })],
    })
    expect(serverSend).not.toHaveBeenCalled()

    const devCode = await (plugin.load as (id: string) => Promise<string>).call(
      { environment: { mode: 'dev', config: { consumer: 'client' } } },
      '\0nuxt:islands-v2-manifest',
    )
    expect(devCode).toContain('import.meta.hot.accept')

    const buildCode = await (plugin.load as (id: string) => Promise<string>).call(
      { environment: { mode: 'build', config: { consumer: 'client' } } },
      '\0nuxt:islands-v2-manifest',
    )
    expect(buildCode).not.toContain('import.meta.hot')
  })

  it('scans imports in normal <script> blocks (Options API) and Lazy-prefixed auto-imports', async () => {
    const registered: Array<[string, string, { path: string, export: string }]> = []
    const optionsSfc = `
<template>
  <Counter v-load-client />
  <AliasedCounter v-load-client />
  <LazyAutoCounter v-load-client />
  <ImportedLazy v-load-client />
</template>
<script lang="ts">
import Counter from './Counter.vue'
import { LazyAutoCounter as ImportedLazy } from '#components'
export default defineComponent({
  components: {
    Counter,
    AliasedCounter: Counter,
    ImportedLazy,
  },
})
</script>
`
    await scanSfcSource(optionsSfc, '/app/components/Options.server.vue', {
      root: '/app',
      additionalImports: new Map([['AutoCounter', { path: '/app/components/AutoCounter.vue', export: 'default' }]]),
      serverOnlyFiles: new Set(),
      registerTarget: (sfcFile, tag, target) => { registered.push([sfcFile, tag, target]) },
      warn: () => {},
    })

    expect(registered).toEqual([
      ['/app/components/Options.server.vue', 'Counter', { path: '/app/components/Counter.vue', export: 'default' }],
      ['/app/components/Options.server.vue', 'AliasedCounter', { path: '/app/components/Counter.vue', export: 'default' }],
      ['/app/components/Options.server.vue', 'LazyAutoCounter', { path: '/app/components/AutoCounter.vue', export: 'default' }],
      ['/app/components/Options.server.vue', 'ImportedLazy', { path: '/app/components/AutoCounter.vue', export: 'default' }],
    ])
  })
})
