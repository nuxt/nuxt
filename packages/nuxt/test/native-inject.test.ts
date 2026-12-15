import assert from 'node:assert/strict'
import vue from '@vitejs/plugin-vue'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { type InlineConfig, build as viteBuild } from 'vite'
import { expect, it, vi } from 'vitest'
import { type UnimportOptions, createUnimport } from 'unimport'
import { KeyedFunctionsPlugin } from '../src/compiler/plugins/keyed-functions.ts'
import { TreeShakeComposablesPlugin } from '../src/core/plugins/tree-shake.ts'
import { TransformPlugin } from '../src/imports/transform.ts'

const modules: Record<string, string> = {
  '/main.js': `
    import App from '/App.vue'
    import { key, mounted, order } from '/ordered.js'
    import other from '/other.js'
    import stub from '/stub.js'
    import load from '/load.js'
    import dep from '/node_modules/dep/index.js'
    import included from '/node_modules/included/index.js'
    import virtual from 'virtual:provided'
    import query from '/data.txt?file=x.js'
    import excluded from '/foo/foo/excluded.js'
    export default {
      App,
      helper: helper(),
      greeting: greet(),
      other: other(),
      stub: stub(),
      fetch: load(),
      dep, included, virtual, query, excluded,
      key, mounted, order,
    }
  `,
  '/App.vue': `
    <script setup>const message = greet()</script>
    <template><p>{{ message }} {{ helper() }}</p></template>
  `,
  '/utils.js': `export function helper() { return 'helper' }\nexport default function greet() { return 'hi' }`,
  '/foo/foo/excluded.js': 'export default typeof helper',
  '/ordered.js': `
    export const key = getKey()
    export const mounted = mount()
    export { order } from '/shared.js'
  `,
  '/shared.js': 'export const order = []',
  '/key.js': `import { order } from '/shared.js'; order.push('key'); export default () => useState(() => 1)`,
  '/mounted.js': `import { order } from '/shared.js'; order.push('mounted'); export default () => onMounted()`,
  '/state.js': 'export const useState = (init, key) => key',
  '/custom.js': 'export const onMounted = () => true',
  '/other.js': `import { helper } from '#imports'\nexport default () => helper()`,
  '/stub.js': 'export default () => useScriptStub()',
  '/load.js': 'export default () => $fetch()',
  '#app/composables/script-stubs': `export const useScriptStub = () => 'stub'`,
  '#build/fetch': `export const $fetch = () => 'fetch'`,
  '/node_modules/dep/index.js': 'export default typeof helper',
  '/node_modules/included/index.js': 'export default typeof helper',
  '\0provided.js': 'export default typeof helper',
  '/data.txt?file=x.js': 'export default typeof helper',
}

async function build (nativeInject: boolean, options: Partial<UnimportOptions> = {}) {
  const ctx = createUnimport({
    injectAtEnd: true,
    parser: 'oxc',
    ...options,
    virtualImports: ['#imports'],
    addons: { vueTemplate: true, vueDirectives: true },
    imports: [
      { name: 'default', as: 'mount', from: '/mounted.js' },
      { name: 'default', as: 'getKey', from: '/key.js' },
      { name: 'useState', from: '/state.js' },
      { name: 'onMounted', from: '/custom.js' },
      { name: 'helper', from: '/utils.js' },
      { name: 'default', as: 'greet', from: '/utils.js' },
      { name: 'useScriptStub', from: '#app/composables/script-stubs' },
    ],
  })
  const inject = vi.spyOn(ctx, 'injectImports')
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: '/main.js', formats: ['es'], fileName: 'main' },
    },
    plugins: [
      {
        name: 'fixtures',
        enforce: 'pre',
        resolveId: id => id === 'virtual:provided' ? '\0provided.js' : id in modules ? id : undefined,
        load: id => modules[id],
      },
      vue(),
      TransformPlugin({
        ctx,
        options: {
          nativeInject,
          transform: { include: [/\/(other)\.js$/, /\/included\//], exclude: [/\/included\//, /\/(foo)\/\1\//] },
        },
      }).vite(),
      KeyedFunctionsPlugin({
        keyedFunctions: [{ name: 'useState', source: '/state.js', argumentLength: 2 }],
        alias: {},
        rootDir: '/',
      }).vite(),
      TreeShakeComposablesPlugin({ composables: { vue: ['onMounted'] } }).vite(),
    ],
  })
  assert(Array.isArray(result) && result[0]?.output[0])
  const mod = await import(`data:text/javascript,${encodeURIComponent(result[0].output[0].code)}`)
  const transformed = inject.mock.calls.map(([, id]) => id).filter(id => id && id in modules).sort()
  const { App, ...values } = mod.default
  return { values, html: await renderToString(h(App)), transformed }
}

it('respects Nuxt filters and injects imports before other transforms', async () => {
  const js = await build(false)
  const native = await build(true)
  expect(js.html).toBe('<p>hi helper</p>')
  expect(js.values).toEqual({
    helper: 'helper',
    greeting: 'hi',
    other: 'helper',
    stub: 'stub',
    fetch: 'fetch',
    dep: 'undefined',
    included: 'function',
    virtual: 'function',
    query: 'undefined',
    excluded: 'undefined',
    key: expect.stringMatching(/^\$/),
    mounted: true,
    order: ['key', 'mounted'],
  })
  expect(native.html).toBe(js.html)
  expect(native.values).toEqual(js.values)
  expect(js.transformed).toEqual(['\0provided.js', '/App.vue', '/custom.js', '/key.js', '/load.js', '/main.js', '/mounted.js', '/node_modules/included/index.js', '/ordered.js', '/other.js', '/shared.js', '/state.js', '/stub.js', '/utils.js'])
  expect(native.transformed).toEqual(['\0provided.js', '/load.js', '/node_modules/included/index.js', '/ordered.js', '/other.js', '/stub.js'])
})

it.each([{ collectMeta: true }, { mergeExisting: true }, { parser: 'regex' as const }])('uses unimport when configured with %j', async (options) => {
  expect(await build(true, options)).toEqual(await build(false, options))
})

it('keeps native injection local to the build that installed it', async () => {
  const ctx = createUnimport({ imports: [{ name: 'helper', from: '/utils.js' }], virtualImports: [] })
  const inject = vi.spyOn(ctx, 'injectImports')
  const plugin = TransformPlugin({ ctx, options: { nativeInject: true } }).vite()
  const config = {
    configFile: false,
    logLevel: 'silent',
    build: { write: false, lib: { entry: '/entry.js', formats: ['es'], fileName: 'main' } },
    plugins: [
      {
        name: 'fixtures',
        resolveId: id => id === '/entry.js' || id in modules ? id : undefined,
        load: id => id === '/entry.js' ? 'export default helper()' : modules[id],
      },
      plugin,
    ],
  } satisfies InlineConfig

  const result = await viteBuild({
    ...config,
    plugins: [{
      name: 'nested-plugins',
      options: input => ({ ...input, plugins: [input.plugins] }),
      async buildStart () {
        await viteBuild(config)
        expect(inject.mock.calls.some(([, id]) => id === '/entry.js')).toBe(false)
      },
    }, ...config.plugins],
  })
  assert(Array.isArray(result) && result[0]?.output[0])
  const mod = await import(`data:text/javascript,${encodeURIComponent(result[0].output[0].code)}`)
  expect(mod.default).toBe('helper')
})
