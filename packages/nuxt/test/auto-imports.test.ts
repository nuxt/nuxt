import { readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'pathe'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { parseSync } from 'rolldown/utils'
import * as VueFunctions from 'vue'
import type { Import, Unimport } from 'unimport'
import { createUnimport, scanDirExports } from 'unimport'
import type { Plugin } from 'vite'
import { registry as scriptRegistry } from '@nuxt/scripts/registry'
import { useServerBuild } from '@nuxt/kit/internal'
import { runWithNuxtContext, writeTypes } from '@nuxt/kit'
import { createApp } from '../src/core/app.ts'
import { RemovedImportsPlugin, TransformPlugin, getImportsSignature } from '../src/imports/transform.ts'
import { defaultPresets, removedImports, scriptsStubsPreset } from '../src/imports/presets.ts'
import { captureConsole } from '../../../test/capture-console.ts'
import { linkWorkspacePackages } from '../../../test/link-workspace-packages.ts'
import { build, loadNuxt } from '../src/index.ts'

describe('imports:transform', () => {
  const imports: Import[] = [
    { name: 'ref', as: 'ref', from: 'vue' },
    { name: 'computed', as: 'computed', from: 'bar' },
    { name: 'foo', as: 'foo', from: 'excluded' },
  ]

  const ctx = createUnimport({
    injectAtEnd: true,
    parser: 'oxc',
    imports,
  })

  const transformPlugin = TransformPlugin({ ctx, options: { transform: { exclude: [/node_modules/] } } }).raw({}, { framework: 'rollup', versions: {} }) as Plugin
  const transform = async (source: string) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    const result = await (transformPlugin.transform! as Function).call({ error: null, warn: null } as any, source, '')
    return typeof result === 'string' ? result : result?.code
  }

  it('should correct inject', async () => {
    expect(await transform('const a = ref(0)')).toMatchInlineSnapshot('"import { ref } from \'vue\';\nconst a = ref(0)"')
  })

  it('should ignore existing imported', async () => {
    expect(await transform('import { ref } from "foo"; const a = ref(0)')).to.equal(undefined)
    expect(await transform('import { computed as ref } from "foo"; const a = ref(0)')).to.equal(undefined)
    expect(await transform('import ref from "foo"; const a = ref(0)')).to.equal(undefined)
    expect(await transform('import { z as ref } from "foo"; const a = ref(0)')).to.equal(undefined)
    expect(await transform('let ref = () => {}; const a = ref(0)')).to.equal(undefined)
    expect(await transform('let { ref } = Vue; const a = ref(0)')).to.equal(undefined)
    expect(await transform('let [\ncomputed,\nref\n] = Vue; const a = ref(0); const b = ref(0)')).to.equal(undefined)
  })

  it('should inject when a local variable of the same name is declared in a nested scope', async () => {
    expect(await transform('const a = ref(0); function foo () { const ref = 1; return ref }')).toMatchInlineSnapshot('"import { ref } from \'vue\';\nconst a = ref(0); function foo () { const ref = 1; return ref }"')
  })

  it('should ignore comments', async () => {
    const result = await transform('// import { computed } from "foo"\n;const a = computed(0)')
    expect(result).toMatchInlineSnapshot(`
      "import { computed } from 'bar';
      // import { computed } from "foo"
      ;const a = computed(0)"
    `)
  })

  it('should exclude files from transform', async () => {
    expect(await transform('excluded')).toEqual(undefined)
  })

  it('should include files matching a global pattern on every check', async () => {
    const plugin = TransformPlugin({ ctx, options: { autoImport: true, transform: { include: [/\.custom$/g] } } }).raw({}, { framework: 'rollup', versions: {} }) as Plugin & { transformInclude: (id: string) => boolean }
    const id = '/node_modules/pkg/example.custom'
    expect(plugin.transformInclude(id)).toBe(true)
    expect(plugin.transformInclude(id)).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    const result = await (plugin.transform! as Function).call({ error: null, warn: null } as any, 'const a = ref(0)', id)
    expect(result?.code).toContain('import { ref } from \'vue\'')
  })

  describe('$fetch', () => {
    const plugin = (autoImport: boolean) => TransformPlugin({
      ctx: createUnimport({ injectAtEnd: true, parser: 'oxc', virtualImports: ['#imports'], imports: [...imports, { name: '$fetch', from: '#build/fetch' }] }),
      options: { autoImport },
    }).raw({}, { framework: 'rollup', versions: {} }) as Plugin
    const transformWith = async (autoImport: boolean, source: string, id: string) => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
      const result = await (plugin(autoImport).transform! as Function).call({ error: null, warn: null } as any, source, id)
      return typeof result === 'string' ? result : result?.code
    }

    it('should inject `$fetch` into module runtime code', async () => {
      expect(await transformWith(true, 'const a = ref(0); export const load = () => $fetch(\'/messages.json\')', '/project/node_modules/some-module/dist/runtime/context.js'))
        .toMatchInlineSnapshot(`
          "import { $fetch } from '#build/fetch';
          const a = ref(0); export const load = () => $fetch('/messages.json')"
        `)
    })

    it('should inject `$fetch` alongside a module\'s `#imports`', async () => {
      expect(await transformWith(true, 'import { ref } from \'#imports\'\nexport const load = () => $fetch(\'/messages.json\')', '/project/node_modules/some-module/dist/runtime/context.js'))
        .toMatchInlineSnapshot(`
          "import { $fetch } from '#build/fetch';
          import { ref } from 'vue';

          export const load = () => $fetch('/messages.json')"
        `)
    })

    it('should inject `$fetch` when auto-imports are disabled', async () => {
      expect(await transformWith(false, 'export const load = () => $fetch(\'/api\')', '/project/app/utils/load.ts'))
        .toMatchInlineSnapshot(`
          "import { $fetch } from '#build/fetch';
          export const load = () => $fetch('/api')"
        `)
    })

    it('should not inject `$fetch` where it is a property or a local binding', async () => {
      expect(await transformWith(true, 'export const load = (app) => app.$fetch(\'/api\')', '/project/node_modules/some-module/dist/runtime/context.js')).toBeUndefined()
      expect(await transformWith(true, 'const $fetch = globalThis.fetch; export const load = () => $fetch(\'/api\')', '/project/node_modules/some-module/dist/runtime/context.js')).toBeUndefined()
    })

    it('should inject `$fetch` when `#imports` imports it under a different alias', async () => {
      const code = await transformWith(
        true,
        'import { $fetch as fetcher } from \'#imports\'\nexport const load = () => $fetch(\'/api\')\nexport { fetcher }',
        '/project/node_modules/some-module/dist/runtime/context.js',
      )
      expect(code).toMatch(/import\s*\{\s*\$fetch\s*\}\s*from\s*['"]#build\/fetch['"]/)
      expect(code).toMatch(/import\s*\{\s*\$fetch as fetcher\s*\}\s*from\s*['"]#build\/fetch['"]/)
    })
  })

  it('should inject Unicode-named composables', async () => {
    const localCtx = createUnimport({ parser: 'oxc', imports: [{ name: 'café', from: '/project/composables/cafe.ts' }] })
    const plugin = TransformPlugin({ ctx: localCtx, options: { autoImport: true } }).raw({}, { framework: 'rollup', versions: {} }) as any
    const result = await plugin.transform.call({}, 'export const value = café()', '/project/entry.ts')
    expect(result?.code).toContain('/project/composables/cafe.ts')
  })

  it('should not rewrite import-shaped JSX content when autoImport is disabled', async () => {
    const localCtx = createUnimport({ parser: 'oxc', virtualImports: ['#imports'], imports: [{ name: 'ref', from: 'vue' }] })
    const source = 'const ref = 1;\nexport const Example = () => <pre>\nimport { ref } from \'#imports\'\n</pre>;'
    const plugin = TransformPlugin({ ctx: localCtx, options: { autoImport: false } }).raw({}, { framework: 'rollup', versions: {} }) as any
    const result = await plugin.transform.call({}, source, '/project/example.jsx')
    expect(result?.code ?? source).toBe(source)
  })

  it('should keep production cached transforms separate by environment sourcemap setting', async () => {
    const localCtx = createUnimport({ parser: 'oxc', imports: [{ name: 'ref', from: 'vue' }] })
    const plugin = TransformPlugin({
      ctx: localCtx,
      options: { autoImport: true },
      sourcemap: true,
      nuxt: { options: { dev: false } } as any,
    }).raw({}, { framework: 'rollup', versions: {} }) as any
    const source = 'export const value = ref(0)'
    const run = (sourcemap: boolean) => plugin.transform.call(
      { environment: { config: { build: { sourcemap } } } },
      source,
      '/project/entry.ts',
    )
    const withoutMap = await run(false)
    const withMap = await run(true)
    expect(withoutMap.code).toMatch(/import\s*\{\s*ref\s*\}\s*from\s*['"]vue['"]/)
    expect(withoutMap.map).toBeUndefined()
    expect(withMap.code).toBe(withoutMap.code)
    expect(withMap.map?.mappings).toBeTruthy()
    expect(await run(false)).toBe(withoutMap)
    expect(await run(true)).toBe(withMap)

    await localCtx.modifyDynamicImports((imports) => {
      imports.push({ name: 'ref', from: 'vue-next', priority: 10 })
    })
    const updated = await run(false)
    expect(updated.code).toMatch(/import\s*\{\s*ref\s*\}\s*from\s*['"]vue-next['"]/)

    const resolveIdCtx = createUnimport({ parser: 'oxc', imports: [{ name: 'ref', from: 'vue' }], resolveId: id => id })
    const resolveIdPlugin = TransformPlugin({
      ctx: resolveIdCtx,
      options: { autoImport: true, resolveId: id => id },
      nuxt: { options: { dev: false } } as any,
    }).raw({}, { framework: 'rollup', versions: {} }) as any
    expect(await resolveIdPlugin.transform.call({}, 'export const v = lateAdded()', '/project/late.ts')).toBeUndefined()
    await resolveIdCtx.modifyDynamicImports((imports) => {
      imports.push({ name: 'lateAdded', from: 'late-pkg' })
    })
    expect((await resolveIdPlugin.transform.call({}, 'export const v = lateAdded()', '/project/late.ts'))?.code).toContain('late-pkg')
  })

  it('should handle empty virtualImports, CRLF continuations, escaped identifiers, and unimport options', async () => {
    const emptyVirtualCtx = createUnimport({ parser: 'oxc', virtualImports: ['', '#imports'], imports: [{ name: 'ref', from: 'vue' }] })
    const emptyVirtualPlugin = TransformPlugin({
      ctx: emptyVirtualCtx,
      options: { autoImport: false, virtualImports: ['', '#imports'] },
    }).raw({}, { framework: 'rollup', versions: {} }) as any
    const emptyVirtualResult = await emptyVirtualPlugin.transform.call({}, 'import { ref } from \'#imports\'\nexport const x = ref(0)', '/project/a.ts')
    expect(emptyVirtualResult?.code).toContain('from \'vue\'')

    const crlfSource = 'const s = "a\\\r\nimport { ref } from \'#imports\'\r\n"'
    expect((await emptyVirtualPlugin.transform.call({}, crlfSource, '/project/crlf.ts'))?.code ?? crlfSource).toBe(crlfSource)

    const escapedCtx = createUnimport({ parser: 'oxc', imports: [{ name: 'ref', from: 'vue' }] })
    const escapedPlugin = TransformPlugin({ ctx: escapedCtx, options: { autoImport: true } }).raw({}, { framework: 'rollup', versions: {} }) as any
    expect((await escapedPlugin.transform.call({}, 'export const x = r\\u0065f(0)', '/project/esc.ts'))?.code).toContain('from \'vue\'')

    const metaCtx = createUnimport({
      parser: 'oxc',
      virtualImports: ['#imports'],
      imports: [{ name: 'ref', from: 'vue' }],
      collectMeta: true,
      resolveId: id => id === 'vue' ? 'vue-shim' : undefined,
    })
    const metaPlugin = TransformPlugin({
      ctx: metaCtx,
      options: { autoImport: false, collectMeta: true, resolveId: id => id === 'vue' ? 'vue-shim' : undefined },
    }).raw({}, { framework: 'rollup', versions: {} }) as any
    const metaRes = await metaPlugin.transform.call({}, 'import { ref } from \'#imports\'\nexport const x = ref(0)', '/project/meta.ts')
    expect(metaRes?.code).toContain('vue-shim')
    expect(metaCtx.getMetadata()?.injectionsUsageMap.get('ref')).toBeDefined()

    const disabledSource = '// @imports-disable\nimport { ref } from \'#imports\'\nexport const x = ref(0)'
    expect(await emptyVirtualPlugin.transform.call({}, disabledSource, '/project/disabled.ts')).toBeUndefined()

    const attrSource = 'import { ref } from \'#imports\' with { type: \'json\' }\nexport const x = ref(0)'
    const attrResult = await emptyVirtualPlugin.transform.call({}, attrSource, '/project/attr.ts')
    expect(attrResult?.code ?? attrSource).not.toMatch(/^\s*with\s*\{/m)

    const stickyPlugins = [TransformPlugin({
      ctx: escapedCtx,
      options: { autoImport: true, transform: { exclude: [/features/y] } },
    }).raw({}, { framework: 'vite', versions: {} })].flat() as Array<{ transform: { filter: { id: { exclude: RegExp[] } } } }>
    const exclude = stickyPlugins[0]!.transform.filter.id.exclude
    expect(exclude.some(re => re.test('/app/features/page.ts'))).toBe(false)
    expect(exclude.some(re => re.test('features/page.ts'))).toBe(true)
  })

  describe('vite split transform filters', () => {
    it.each([
      ['/project/entry.ts', 'export const value = ref(0)', {}],
      ['/project/node_modules/pkg/entry.js', 'import { ref } from \'#imports\'; export const value = ref(0)', {}],
      ['/project/entry.custom', 'export const value = ref(0)', { include: [/\.custom$/] }],
    ])('should inject imports through Vite for %s', async (id, source, transform) => {
      const { build } = await import('vite')
      const localCtx = createUnimport({ parser: 'oxc', virtualImports: ['#imports'], imports: [{ name: 'ref', from: 'vue' }] })
      const result = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [
          {
            name: 'test-entry',
            resolveId: moduleId => moduleId === id ? id : undefined,
            load: moduleId => moduleId === id ? source : undefined,
          },
          TransformPlugin({ ctx: localCtx, options: { autoImport: true, transform } }).vite({}),
        ],
        build: {
          write: false,
          minify: false,
          lib: { entry: id, formats: ['es'] },
          rolldownOptions: { external: ['vue'] },
        },
      })
      const chunks = [result].flat().flatMap(output => 'output' in output ? output.output : [])
      const code = chunks.filter(chunk => chunk.type === 'chunk').map(chunk => chunk.code).join('\n')
      expect(code).toMatch(/import\s*\{[^}]*ref[^}]*\}\s*from\s*["']vue["']/)
      expect(code).not.toContain('#imports')
      expect(code).toContain('ref(0)')
    })
  })

  describe('removed imports', () => {
    const transformWith = async (source: string, id: string, autoImport = true) => {
      const reported: Array<[string, string[]]> = []
      const plugin = RemovedImportsPlugin({
        ctx: createUnimport({ parser: 'oxc', imports: [...imports, { name: 'useServerHeadSafe', from: '/project/app/composables/head.ts' }] }),
        options: { autoImport },
        imports: removedImports,
        onRemovedImports: (id, imports) => reported.push([id, imports.map(i => i.name)]),
      }).raw({}, { framework: 'rollup', versions: {} }) as {
        transformInclude: (id: string) => boolean
        transform: { filter: { code: { include: RegExp } }, handler: (code: string, id: string) => Promise<unknown> }
      }
      if (plugin.transformInclude(id) && plugin.transform.filter.code.include.test(source)) {
        await plugin.transform.handler(source, id)
      }
      return reported
    }

    it('should report former auto-imports used without an import', async () => {
      expect(await transformWith('useServerHead({}); useServerSeoMeta({}); const a = ref(0)', '/project/app/app.vue'))
        .toEqual([['/project/app/app.vue', ['useServerHead', 'useServerSeoMeta']]])
    })

    it('should not report former auto-imports that are imported, declared or in a dependency', async () => {
      expect(await transformWith('import { useServerHead } from \'@unhead/vue\'\nuseServerHead({})', '/project/app/app.vue')).toEqual([])
      expect(await transformWith('const useServerHead = () => {}; useServerHead()', '/project/app/app.vue')).toEqual([])
      expect(await transformWith('useServerHeadSafe({})', '/project/app/app.vue')).toEqual([])
      expect(await transformWith('useServerHead({})', '/project/node_modules/some-module/dist/runtime/plugin.js')).toEqual([])
      expect(await transformWith('useServerHead({})', '/project/app/app.vue', false)).toEqual([])
    })
  })
})

const excludedNuxtHelpers = ['useHydration', 'useHead', 'useSeoMeta']

describe('imports:nuxt', () => {
  it('should register every composable globally', () => {
    const entrypointPath = fileURLToPath(new URL('../src/app/composables/index.ts', import.meta.url))
    const { module } = parseSync(entrypointPath, readFileSync(entrypointPath, 'utf8'))
    const names = module.staticExports.flatMap(statement => statement.entries.filter(entry => !entry.isType).map(entry => entry.exportName.name).filter((name): name is string => !!name))
    const registered = new Set(defaultPresets.flatMap(a => a.from.startsWith('#app/') ? a.imports : []))

    expect(names.length).toBeGreaterThan(0)
    expect(names.filter(name => !excludedNuxtHelpers.includes(name) && !registered.has(name))).toEqual([])
  })
})

const excludedVueHelpers = [
  // Already globally registered
  'defineEmits',
  'defineExpose',
  'defineModel',
  'defineOptions',
  'defineProps',
  'defineSlots',
  'withDefaults',
  'stop',
  //
  '__esModule',
  'devtools',
  'EffectScope',
  'ReactiveEffect',
  'stop',
  'assertNumber',
  'camelize',
  'capitalize',
  'normalizeClass',
  'normalizeProps',
  'normalizeStyle',
  'toDisplayString',
  'toHandlerKey',
  'BaseTransition',
  'BaseTransitionPropsValidators',
  'Comment',
  'Fragment',
  'KeepAlive',
  'Static',
  'Suspense',
  'Teleport',
  'Text',
  'callWithAsyncErrorHandling',
  'callWithErrorHandling',
  'cloneVNode',
  'compatUtils',
  'createBlock',
  'createCommentVNode',
  'createElementBlock',
  'createElementVNode',
  'createHydrationRenderer',
  'createPropsRestProxy',
  'createRenderer',
  'createSlots',
  'createStaticVNode',
  'createTextVNode',
  'createVNode',
  'getTransitionRawChildren',
  'guardReactiveProps',
  'handleError',
  'initCustomFormatter',
  'isMemoSame',
  'isRuntimeOnly',
  'isVNode',
  'mergeDefaults',
  'mergeModels',
  'mergeProps',
  'openBlock',
  'popScopeId',
  'pushScopeId',
  'queuePostFlushCb',
  'registerRuntimeCompiler',
  'renderList',
  'renderSlot',
  'resolveComponent',
  'resolveDirective',
  'resolveDynamicComponent',
  'resolveFilter',
  'resolveTransitionHooks',
  'setBlockTracking',
  'setDevtoolsHook',
  'setTransitionHooks',
  'ssrContextKey',
  'ssrUtils',
  'toHandlers',
  'transformVNodeArgs',
  'useSSRContext',
  'version',
  'warn',
  'watchPostEffect',
  'watchSyncEffect',
  'withAsyncContext',
  'Transition',
  'TransitionGroup',
  'VueElement',
  'ErrorTypeStrings',
  'createApp',
  'createSSRApp',
  'defineCustomElement',
  'defineSSRCustomElement',
  'hydrate',
  'initDirectivesForSSR',
  'render',
  'vModelCheckbox',
  'vModelDynamic',
  'vModelRadio',
  'vModelSelect',
  'vModelText',
  'vShow',
  'compile',
  'DeprecationTypes',
  'ErrorCodes',
  'TrackOpTypes',
  'TriggerOpTypes',
  'useHost',
  'hydrateOnVisible',
  'hydrateOnMediaQuery',
  'hydrateOnInteraction',
  'hydrateOnIdle',
  'onWatcherCleanup',
  'getCurrentWatcher',
  'patchProp',
  'nodeOps',
  'MoveType',
  'NULL_DYNAMIC_COMPONENT',
  'VueElementBase',
  'defineVaporAsyncComponent',
  'setIsHydratingEnabled',
  'useInstanceOption',
  'module.exports',
]

describe('imports:vue', () => {
  it('should register every Vue helper globally', () => {
    const registered = new Set(defaultPresets.find(a => a.from === 'vue')!.imports)
    expect(Object.keys(VueFunctions).filter(name => !excludedVueHelpers.includes(name) && !registered.has(name))).toEqual([])
  })
})

describe('imports:nuxt/scripts', async () => {
  const scripts = await scriptRegistry().then(r => r.map(s => s.import?.name).filter(Boolean))
  const globalScripts = new Set([
    'useScript',
    'useScriptEventPage',
    'useScriptTriggerElement',
    'useScriptTriggerConsent',
    // registered separately
    'useScriptGoogleTagManager',
    'useScriptGoogleAnalytics',
  ])
  it('should stub exactly the composables in the @nuxt/scripts registry', () => {
    expect(scriptsStubsPreset.imports.filter(name => !globalScripts.has(name as string) && !scripts.includes(name as string))).toEqual([])
    expect(scripts.filter(name => !scriptsStubsPreset.imports.includes(name!))).toEqual([])
  })
})

describe('imports:hot-update', () => {
  function setup () {
    const version = { current: 0 }
    const [plugin] = [TransformPlugin({
      ctx: createUnimport({ imports: [] }),
      options: {},
      refreshImports: file => file.startsWith('/app/composables/') ? Promise.resolve() : undefined,
      getImportsVersion: () => version.current,
    }).raw({}, { framework: 'vite', versions: {} })].flat() as Array<Plugin & { vite: { hotUpdate: { handler: (this: unknown, ctx: unknown) => Promise<void> } } }>
    const invalidated: string[] = []
    const environment = (name: string) => ({ moduleGraph: { invalidateModule: (mod: { id: string }) => invalidated.push(`${name}:${mod.id}`) } })
    const environments = { client: environment('client'), ssr: environment('ssr') }
    const importer = { id: '/app/pages/index.vue' }
    const hotUpdate = (file: string, env: keyof typeof environments = 'client') => plugin!.vite.hotUpdate.handler.call({ environment: environments[env] }, { file, modules: [{ importers: new Set([importer]) }] })
    return { hotUpdate, invalidated, version }
  }

  it('keeps importers while the available imports are unchanged', async () => {
    const { hotUpdate, invalidated } = setup()

    await hotUpdate('/app/composables/counter.ts')
    await hotUpdate('/app/composables/counter.ts', 'ssr')
    expect(invalidated).toEqual([])
  })

  it('invalidates the importers of each edited file once the available imports change', async () => {
    const { hotUpdate, invalidated, version } = setup()

    version.current++
    await hotUpdate('/app/composables/counter.ts')
    await hotUpdate('/app/composables/counter.ts', 'ssr')
    expect(invalidated).toEqual(['client:/app/pages/index.vue', 'ssr:/app/pages/index.vue'])

    await hotUpdate('/app/composables/counter.ts')
    expect(invalidated).toHaveLength(2)

    await hotUpdate('/app/composables/other.ts')
    expect(invalidated).toHaveLength(3)

    await hotUpdate('/app/pages/about.vue')
    expect(invalidated).toHaveLength(3)
  })
})

describe('imports:rescan', () => {
  it('drops the exports of a deleted barrel file', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-imports-rescan-'))
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
    await linkWorkspacePackages(rootDir)
    await mkdir(join(rootDir, 'composables'))
    await mkdir(join(rootDir, 'internal'))
    await writeFile(join(rootDir, 'internal/foo.ts'), 'export const useFoo = () => 1\n')
    await writeFile(join(rootDir, 'composables/index.ts'), 'export * from \'../internal/foo\'\n')
    const logs = captureConsole()
    onTestFinished(logs.restore)

    const nuxt = await loadNuxt({ cwd: rootDir, ready: false, overrides: { srcDir: rootDir, logLevel: 'silent' } })
    onTestFinished(() => nuxt.close())
    let ctx: Unimport | undefined
    nuxt.hook('imports:context', (c) => { ctx = c })
    await nuxt.ready()
    const names = async () => (await ctx!.getImports()).map(i => i.as ?? i.name)
    expect(await names()).toContain('useFoo')

    await rm(join(rootDir, 'composables/index.ts'))
    await nuxt.callHook('builder:watch', 'unlink', 'composables/index.ts')
    expect(await names()).not.toContain('useFoo')
    logs.expectNoLogs()
  })

  it('names a declaration rather than a source added next to it', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-imports-rescan-'))
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
    await linkWorkspacePackages(rootDir)
    await mkdir(join(rootDir, 'shared/types'), { recursive: true })
    await writeFile(join(rootDir, 'shared/types/thing.d.ts'), 'export interface Thing { a: string }\n')

    const buildDir = join(rootDir, '.nuxt')
    const nuxt = await loadNuxt({ cwd: rootDir, ready: true, overrides: { srcDir: rootDir, buildDir, dev: true, _prepare: true, logLevel: 'silent' } })
    onTestFinished(() => nuxt.close())
    await build(nuxt)
    const templates = ['imports.d.ts', 'types/imports.d.ts', 'types/shared-imports.d.ts']
    const read = () => templates.map(file => /shared\/types\/thing[\w.]*/.exec(readFileSync(join(buildDir, file), 'utf8'))?.[0])
    expect(read()).toEqual(templates.map(() => 'shared/types/thing.js'))

    await writeFile(join(rootDir, 'shared/types/thing.ts'), 'const internal = 1\nconsole.log(internal)\n')
    await nuxt.callHook('builder:watch', 'add', 'shared/types/thing.ts')
    await expect.poll(read).toEqual(templates.map(() => 'shared/types/thing.d.js'))
  })

  it('scans again for a change that lands during the follow-up scan', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-imports-rescan-'))
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
    await linkWorkspacePackages(rootDir)
    await mkdir(join(rootDir, 'composables'))
    const nuxt = await loadNuxt({ cwd: rootDir, ready: false, overrides: { srcDir: rootDir, logLevel: 'silent' } })
    onTestFinished(() => nuxt.close())
    let ctx: Unimport | undefined
    nuxt.hook('imports:context', (c) => { ctx = c })
    await nuxt.ready()

    // each scan is followed by another file, added once the scan has read the directory
    const files = ['a', 'b', 'c', 'd']
    const refreshes: unknown[] = []
    const addNext = () => {
      const name = files.shift()
      if (!name) { return }
      writeFileSync(join(rootDir, `composables/${name}.ts`), `export const use${name.toUpperCase()} = () => 1\n`)
      refreshes.push(nuxt.callHook('builder:watch', 'add', `composables/${name}.ts`))
    }
    nuxt.hook('imports:extend', addNext)
    addNext()
    while (refreshes.length) { await refreshes.shift() }

    const names = (await ctx!.getImports()).map(i => i.as ?? i.name)
    expect(names).toEqual(expect.arrayContaining(['useA', 'useB', 'useC', 'useD']))
  })
})

describe('imports:scan', () => {
  it('auto-imports the type exports of declaration files in the app and server contexts', { timeout: 30_000 }, async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-imports-dts-'))
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
    await mkdir(join(rootDir, 'shared/types'), { recursive: true })
    await writeFile(join(rootDir, 'package.json'), JSON.stringify({ type: 'module' }))
    await writeFile(join(rootDir, 'shared/types/index.d.ts'), 'export interface SharedDeclaration { a: string }\ndeclare const value: string\nexport default value\n')
    await writeFile(join(rootDir, 'shared/types/private.d.ts'), 'export interface PrivateDeclaration { a: string }\n')
    await writeFile(join(rootDir, '.nuxtignore'), 'shared/types/private.d.ts\n')
    await writeFile(join(rootDir, 'shared/types/module.d.mts'), 'export interface ModuleDeclaration { b: number }\n')
    await writeFile(join(rootDir, 'shared/types/common.d.cts'), 'export interface CommonDeclaration { c: boolean }\n')
    await writeFile(join(rootDir, 'shared/types/sibling.js'), 'export default function () { return 1 }\n')
    await writeFile(join(rootDir, 'shared/types/sibling.d.ts'), 'declare const _default: () => number\nexport default _default\nexport interface SiblingType { x: number }\n')
    await linkWorkspacePackages(rootDir)

    const buildDir = join(rootDir, '.nuxt')
    const nuxt = await loadNuxt({ cwd: rootDir, ready: false, overrides: { srcDir: rootDir, buildDir, _prepare: true, logLevel: 'silent' } })
    onTestFinished(() => nuxt.close())
    let ctx: Unimport | undefined
    nuxt.hook('imports:context', (c) => { ctx = c })
    await nuxt.ready()
    await build(nuxt)
    await writeTypes(nuxt)

    const expected = [
      { name: 'CommonDeclaration', as: 'CommonDeclaration', from: 'shared/types/common.d.cts', type: true },
      { name: 'default', as: 'sibling', from: 'shared/types/sibling.js', type: undefined },
      { name: 'default', as: 'types', from: 'shared/types/index.d.ts', type: true },
      { name: 'ModuleDeclaration', as: 'ModuleDeclaration', from: 'shared/types/module.d.mts', type: true },
      { name: 'SharedDeclaration', as: 'SharedDeclaration', from: 'shared/types/index.d.ts', type: true },
      { name: 'SiblingType', as: 'SiblingType', from: 'shared/types/sibling.d.ts', type: true },
    ]
    const declarations = (imports: Import[]) => imports
      .filter(i => i.from.startsWith(join(rootDir, 'shared/types/')))
      .map(i => ({ name: i.name, as: i.as, from: relative(rootDir, i.from), type: i.type }))
      .sort((a, b) => a.name.localeCompare(b.name) || (a.as ?? '').localeCompare(b.as ?? ''))
    expect(declarations(await ctx!.getImports())).toEqual(expected)
    expect(declarations(await useServerBuild(nuxt).imports!())).toEqual(expected)

    const importsMjs = nuxt.vfs['#build/imports.mjs']!
    const serverImportsMjs = readFileSync(join(buildDir, 'types/server-imports.mjs'), 'utf8')
    for (const runtimeModule of [importsMjs, serverImportsMjs]) {
      expect(runtimeModule).not.toContain('shared/types/index')
      expect(runtimeModule).not.toContain('shared/types/module')
      expect(runtimeModule).not.toContain('shared/types/common')
      expect(runtimeModule).toContain('shared/types/sibling')
    }

    const importsDts = readFileSync(join(buildDir, 'imports.d.ts'), 'utf8')
    expect(importsDts).toContain('export { type default as types, type SharedDeclaration } from \'../shared/types/index.js\';')
    expect(importsDts).toContain('export { type ModuleDeclaration } from \'../shared/types/module.mjs\';')
    expect(importsDts).toContain('export { type CommonDeclaration } from \'../shared/types/common.cjs\';')

    const consumerFile = join(rootDir, 'consumer.ts')
    const badValueFile = join(rootDir, 'bad-value.ts')
    await writeFile(consumerFile, [
      'import type { SharedDeclaration, ModuleDeclaration, CommonDeclaration, SiblingType } from \'#imports\'',
      'export const a: SharedDeclaration = { a: \'ok\' }',
      'export const b: ModuleDeclaration = { b: 1 }',
      'export const c: CommonDeclaration = { c: true }',
      'export const d: SiblingType = { x: 2 }',
      'export const g: SharedDeclaration = { a: \'global\' }',
    ].join('\n') + '\n')
    await writeFile(badValueFile, 'import { types } from \'#imports\'\nexport const v = types\n')

    for (const moduleResolution of [ts.ModuleResolutionKind.Bundler, ts.ModuleResolutionKind.NodeNext]) {
      const compilerOptions: ts.CompilerOptions = {
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        types: [],
        module: moduleResolution === ts.ModuleResolutionKind.NodeNext ? ts.ModuleKind.NodeNext : ts.ModuleKind.ESNext,
        moduleResolution,
        paths: { '#imports': [join(buildDir, 'imports.d.ts')] },
      }
      const program = ts.createProgram([consumerFile, badValueFile, join(buildDir, 'types/imports.d.ts')], compilerOptions)
      const diagnostics = ts.getPreEmitDiagnostics(program)
      expect(diagnostics.filter(d => d.file?.fileName === consumerFile)).toEqual([])
      expect(diagnostics.filter(d => d.file?.fileName === badValueFile).map(d => d.code)).toContain(1362)
    }
  })

  it('keeps an ignore rule for every declaration file from .nuxtignore, config, or a module', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-imports-dts-'))
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
    await mkdir(join(rootDir, 'shared/types'), { recursive: true })
    await writeFile(join(rootDir, 'shared/types/index.d.ts'), 'export interface SharedDeclaration { a: string }\n')
    await writeFile(join(rootDir, '.nuxtignore'), '**/*.d.ts\n')
    await linkWorkspacePackages(rootDir)

    const nuxt = await loadNuxt({ cwd: rootDir, ready: false, overrides: { srcDir: rootDir, logLevel: 'silent' } })
    onTestFinished(() => nuxt.close())
    let ctx: Unimport | undefined
    nuxt.hook('imports:context', (c) => { ctx = c })
    await nuxt.ready()

    const names = async (imports: Import[] | Promise<Import[]>) => (await imports).map(i => i.name)
    expect(await names(ctx!.getImports())).not.toContain('SharedDeclaration')
    expect(await names(useServerBuild(nuxt).imports!())).not.toContain('SharedDeclaration')

    const rootDir2 = await mkdtemp(join(tmpdir(), 'nuxt-imports-dts-config-'))
    onTestFinished(() => rm(rootDir2, { recursive: true, force: true }))
    await mkdir(join(rootDir2, 'shared/types'), { recursive: true })
    await writeFile(join(rootDir2, 'shared/types/index.d.ts'), 'export interface SharedDeclaration { a: string }\n')
    await linkWorkspacePackages(rootDir2)

    const nuxt2 = await loadNuxt({
      cwd: rootDir2,
      ready: false,
      overrides: { srcDir: rootDir2, ignore: ['**/*.d.{cts,mts,ts}'], logLevel: 'silent' },
    })
    onTestFinished(() => nuxt2.close())
    let ctx2: Unimport | undefined
    nuxt2.hook('imports:context', (c) => { ctx2 = c })
    await nuxt2.ready()

    expect(await names(ctx2!.getImports())).not.toContain('SharedDeclaration')
    expect(await names(useServerBuild(nuxt2).imports!())).not.toContain('SharedDeclaration')

    const rootDir3 = await mkdtemp(join(tmpdir(), 'nuxt-imports-dts-module-'))
    onTestFinished(() => rm(rootDir3, { recursive: true, force: true }))
    await mkdir(join(rootDir3, 'shared/types'), { recursive: true })
    await writeFile(join(rootDir3, 'shared/types/kept.d.ts'), 'export interface KeptDeclaration { a: string }\n')
    await writeFile(join(rootDir3, 'shared/types/excluded.d.ts'), 'export interface ExcludedDeclaration { a: string }\n')
    await linkWorkspacePackages(rootDir3)

    const nuxt3 = await loadNuxt({
      cwd: rootDir3,
      ready: false,
      overrides: {
        srcDir: rootDir3,
        logLevel: 'silent',
        modules: [(_opts, n) => { n.options.ignore.push('shared/types/excluded.d.ts') }],
      },
    })
    onTestFinished(() => nuxt3.close())
    let ctx3: Unimport | undefined
    nuxt3.hook('imports:context', (c) => { ctx3 = c })
    await nuxt3.ready()

    expect(await names(ctx3!.getImports())).toContain('KeptDeclaration')
    expect(await names(ctx3!.getImports())).not.toContain('ExcludedDeclaration')
    expect(await names(useServerBuild(nuxt3).imports!())).not.toContain('ExcludedDeclaration')
  })
})

describe('imports:signature', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'nuxt-imports-signature-'))
    await mkdir(join(root, 'composables'))
    await mkdir(join(root, 'lib'))
    await writeFile(join(root, 'lib/shared.ts'), 'export const useShared = () => 1\n')
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  async function signatureOf (code: string) {
    await writeFile(join(root, 'composables/counter.ts'), code)
    return getImportsSignature(await scanDirExports([join(root, 'composables')]))
  }

  it('is unchanged by edits that keep the exports', async () => {
    const signature = await signatureOf('export const useCounter = () => 1\n')
    expect(await signatureOf('/** Counts. */\nexport const useCounter = () => 2\n')).toBe(signature)
  })

  it.each([
    ['a renamed export', 'export const useCount = () => 1\n'],
    ['a default export', 'export default () => 1\n'],
    ['a type export', 'export const useCounter = () => 1\nexport type Counter = number\n'],
    ['a re-export from outside the scanned directory', 'export const useCounter = () => 1\nexport * from \'../lib/shared\'\n'],
  ])('changes with %s', async (_, code) => {
    const signature = await signatureOf('export const useCounter = () => 1\n')
    expect(await signatureOf(code)).not.toBe(signature)
  })
})

describe('imports regeneration', () => {
  it('applies declaration-only changes made by imports:extend', async () => {
    let dtsDisabled = false
    let ctx: Unimport | undefined
    const nuxt = await loadNuxt({
      cwd: fileURLToPath(new URL('./imports-preset-fixture', import.meta.url)),
      ready: false,
      overrides: { dev: true, imports: { scan: false } },
    })
    onTestFinished(() => nuxt.close())
    nuxt.hook('imports:context', (context) => { ctx = context })
    nuxt.hook('imports:extend', (imports) => {
      imports.push({ name: 'ref', as: 'declarationRefreshProbe', from: 'vue', dtsDisabled })
    })
    await nuxt.ready()
    expect((await ctx!.getImports()).find(i => i.as === 'declarationRefreshProbe')?.dtsDisabled).toBe(false)
    expect(await ctx!.generateTypeDeclarations()).toContain('declarationRefreshProbe')

    const requests: unknown[] = []
    nuxt.hook('builder:generateApp', (options) => { requests.push(options) })
    await runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'unchanged-refresh-trigger.mjs', write: false }] as any,
      undefined,
    ))
    expect(requests).toEqual([])
    expect(await ctx!.generateTypeDeclarations()).toContain('declarationRefreshProbe')

    dtsDisabled = true
    await runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'declaration-refresh-trigger.mjs', write: false }] as any,
      undefined,
    ))
    expect(requests).toHaveLength(1)
    expect((await ctx!.getImports()).find(i => i.as === 'declarationRefreshProbe')?.dtsDisabled).toBe(true)
    expect(await ctx!.generateTypeDeclarations()).not.toContain('declarationRefreshProbe')
  })

  it('keeps duplicate-import warnings across an unchanged regeneration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-import-problems-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await linkWorkspacePackages(root)
    await mkdir(join(root, 'composables'))
    await writeFile(join(root, 'composables/a.ts'), 'export const useDuplicateProbe = () => 1\n')
    await writeFile(join(root, 'composables/b.ts'), 'export const useDuplicateProbe = () => 2\n')
    const logs = captureConsole()
    onTestFinished(logs.restore)
    const warnings: string[] = []
    const nuxt = await loadNuxt({
      cwd: root,
      ready: false,
      overrides: {
        srcDir: root,
        dev: true,
        devtools: { enabled: false },
        imports: { warn: (message) => { warnings.push(message) } },
      },
    })
    onTestFinished(() => nuxt.close())
    const duplicates = () => warnings.filter(message => message.includes('useDuplicateProbe'))
    await nuxt.ready()
    expect(duplicates()).toHaveLength(1)

    await runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'unchanged-imports-trigger.mjs', write: false }] as any,
      undefined,
    ))
    await writeFile(join(root, 'composables/c.ts'), 'export const useUnrelatedProbe = () => 3\n')
    await runWithNuxtContext(nuxt, () => nuxt.callHook('builder:watch', 'add', 'composables/c.ts'))
    expect(duplicates()).toHaveLength(1)
    logs.expectNoLogs()
  })

  it('retries publishing templates after a failed template update with the same imports', async () => {
    let extra = false
    let failNext = true
    let publishAttempts = 0
    let ctx: Unimport | undefined
    const nuxt = await loadNuxt({
      cwd: fileURLToPath(new URL('./imports-preset-fixture', import.meta.url)),
      ready: false,
      overrides: { dev: true, imports: { scan: false } },
    })
    onTestFinished(() => nuxt.close())
    nuxt.hook('imports:context', (context) => { ctx = context })
    nuxt.hook('imports:extend', (imports) => {
      if (extra) {
        imports.push({ name: 'ref', as: 'retryProbe', from: 'vue' })
      }
    })
    await nuxt.ready()
    nuxt.hook('builder:generateApp', () => {
      publishAttempts++
      if (failNext) {
        failNext = false
        throw new Error('template update failed')
      }
    })

    extra = true
    await expect(runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'retry-trigger-1.mjs', write: false }] as any,
      undefined,
    ))).rejects.toThrow('template update failed')
    expect(publishAttempts).toBe(1)

    await runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'retry-trigger-2.mjs', write: false }] as any,
      undefined,
    ))
    expect(publishAttempts).toBe(2)

    await runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'retry-trigger-3.mjs', write: false }] as any,
      undefined,
    ))
    expect(publishAttempts).toBe(2)

    failNext = true
    extra = false
    await expect(runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'revert-trigger-1.mjs', write: false }] as any,
      undefined,
    ))).rejects.toThrow('template update failed')
    expect(publishAttempts).toBe(3)

    extra = true
    await runWithNuxtContext(nuxt, () => nuxt.callHook(
      'app:templatesGenerated',
      createApp(nuxt),
      [{ filename: 'revert-trigger-2.mjs', write: false }] as any,
      undefined,
    ))
    expect(publishAttempts).toBe(4)
    expect((await ctx!.getImports()).some(i => i.as === 'retryProbe')).toBe(true)
  })
})
