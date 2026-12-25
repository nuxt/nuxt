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
    import ScriptOnly from '/ScriptOnly.vue'
    import { key, mounted, order } from '/ordered.js'
    import other from '/other.js'
    import stub from '/stub.js'
    import load from '/load.js'
    import withAttr from '/with-attr.js'
    import { helper as exportedHelper, value as exportedValue } from '/exported.js'
    import dep from '/node_modules/dep/index.js'
    import included from '/node_modules/included/index.js'
    import virtual from 'virtual:provided'
    import query from '/data.txt?file=x.js'
    import excluded from '/FOO/foo/excluded.js'
    export default {
      App,
      ScriptOnly,
      helper: helper(),
      greeting: greet(),
      other: other(),
      stub: stub(),
      fetch: load(),
      withAttr,
      exportedHelper: exportedHelper(),
      exportedValue,
      dep, included, virtual, query, excluded,
      key, mounted, order,
    }
  `,
  '/App.vue': `
    <script setup>const message = greet()</script>
    <template><p>{{ message }} {{ helper() }}</p></template>
  `,
  '/ScriptOnly.vue': `
    <script setup>const message = greet()</script>
    <template><p>{{ message }}</p></template>
  `,
  '/utils.js': `export function helper() { return 'helper' }\nexport default function greet() { return 'hi' }`,
  '/FOO/foo/excluded.js': 'export default typeof helper',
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
  '/with-attr.js': 'export default jsonData.ok',
  '/exported.js': 'const value = helper(); export { helper, value }',
  '/data.json': '{"ok":true}',
  '#app/composables/script-stubs': `export const useScriptStub = () => 'stub'`,
  '#build/fetch': `export const $fetch = () => 'fetch'`,
  '/node_modules/dep/index.js': 'export default typeof helper',
  '/node_modules/included/index.js': 'export default typeof helper',
  '\0provided.js': 'export default typeof helper',
  '/data.txt?file=x.js': 'export default typeof helper',
}

async function evalBuild (config: InlineConfig) {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    ...config,
  })
  assert(Array.isArray(result) && result[0]?.output[0])
  const mod = await import(`data:text/javascript,${encodeURIComponent(result[0].output[0].code)}`)
  return mod.default
}

async function build (nativeInject: boolean, options: Partial<UnimportOptions> = {}) {
  const ctx = createUnimport({
    injectAtEnd: true,
    parser: 'oxc',
    ...options,
    virtualImports: ['#imports'],
    addons: options.addons ?? { vueTemplate: true, vueDirectives: true },
    imports: [
      { name: 'default', as: 'mount', from: '/mounted.js' },
      { name: 'default', as: 'getKey', from: '/key.js' },
      { name: 'useState', from: '/state.js' },
      { name: 'onMounted', from: '/custom.js' },
      { name: 'helper', from: '/utils.js' },
      { name: 'default', as: 'greet', from: '/utils.js' },
      { name: 'default', as: 'jsonData', from: '/data.json', with: { type: 'json' } },
      { name: 'useScriptStub', from: '#app/composables/script-stubs' },
    ],
  })
  const inject = vi.spyOn(ctx, 'injectImports')
  let sawFlatPlugins = true
  const { App, ScriptOnly, ...values } = await evalBuild({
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
          transform: { include: [/\/(other)\.js$/, /\/included\//], exclude: [/\/included\//, /\/(foo)\/\1\//i] },
        },
      }).vite(),
      {
        name: 'check-flat-plugins',
        options (input) {
          if (Array.isArray(input.plugins)) {
            sawFlatPlugins = input.plugins.every(plugin => !Array.isArray(plugin))
          }
        },
      },
      KeyedFunctionsPlugin({
        keyedFunctions: [{ name: 'useState', source: '/state.js', argumentLength: 2 }],
        alias: {},
        rootDir: '/',
      }).vite(),
      TreeShakeComposablesPlugin({ composables: { vue: ['onMounted'] } }).vite(),
    ],
  })
  const transformed = inject.mock.calls.map(([, id]) => id).filter(id => id && id in modules).sort()
  return {
    values,
    html: await renderToString(h(App)),
    scriptOnlyHtml: await renderToString(h(ScriptOnly)),
    transformed,
    sawFlatPlugins,
  }
}

it('respects Nuxt filters and injects imports before other transforms', async () => {
  const [js, native] = await Promise.all([build(false), build(true)])
  expect(js.html).toBe('<p>hi helper</p>')
  expect(js.scriptOnlyHtml).toBe('<p>hi</p>')
  expect(js.values).toEqual({
    helper: 'helper',
    greeting: 'hi',
    other: 'helper',
    stub: 'stub',
    fetch: 'fetch',
    withAttr: true,
    exportedHelper: 'helper',
    exportedValue: 'helper',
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
  expect(native.scriptOnlyHtml).toBe(js.scriptOnlyHtml)
  expect(native.values).toEqual(js.values)
  expect(native.sawFlatPlugins).toBe(true)
  expect(js.transformed).toEqual(['\0provided.js', '/App.vue', '/ScriptOnly.vue', '/custom.js', '/exported.js', '/key.js', '/main.js', '/mounted.js', '/node_modules/included/index.js', '/ordered.js', '/other.js', '/state.js', '/stub.js', '/utils.js', '/with-attr.js'])
  expect(native.transformed).toEqual(['\0provided.js', '/App.vue', '/exported.js', '/node_modules/included/index.js', '/ordered.js', '/other.js', '/stub.js', '/with-attr.js'])
})

it.each<[string, Partial<UnimportOptions>]>([
  ['collectMeta', { collectMeta: true }],
  ['mergeExisting', { mergeExisting: true }],
  ['regex parser', { parser: 'regex' }],
  ['custom transform addon', { addons: [{ name: 'custom', transform: s => s }] }],
])('falls back to unimport with %s', async (_label, options) => {
  const ctx = createUnimport({
    injectAtEnd: true,
    parser: 'oxc',
    ...options,
    imports: [{ name: 'helper', from: '/utils.js' }],
  })
  const inject = vi.spyOn(ctx, 'injectImports')
  const value = await evalBuild({
    build: { write: false, lib: { entry: '/entry.js', formats: ['es'], fileName: 'main' } },
    plugins: [
      {
        name: 'fixtures',
        resolveId: id => id === '/entry.js' || id in modules ? id : undefined,
        load: id => id === '/entry.js' ? 'export default helper()' : modules[id],
      },
      TransformPlugin({ ctx, options: { nativeInject: true } }).vite(),
    ],
  })
  expect(value).toBe('helper')
  expect(inject.mock.calls.some(([, id]) => id === '/entry.js')).toBe(true)
})

it('preserves explicit #imports without implicit auto-imports when autoImport is false', async () => {
  const ctx = createUnimport({
    parser: 'oxc',
    injectAtEnd: true,
    virtualImports: ['#imports'],
    imports: [{ name: 'helper', from: '/utils.js' }],
  })
  const value = await evalBuild({
    build: { write: false, minify: false, lib: { entry: '/entry.js', formats: ['es'], fileName: 'main' } },
    plugins: [
      {
        name: 'fixtures',
        resolveId: id => id === '/entry.js' || id === '/utils.js' ? id : undefined,
        load: id => id === '/entry.js'
          ? `import { helper as explicit } from '#imports'; export default { explicit: explicit(), implicit: typeof helper }`
          : modules[id],
      },
      TransformPlugin({ ctx, options: { nativeInject: true, autoImport: false } }).vite(),
    ],
  })
  expect(value).toEqual({ explicit: 'helper', implicit: 'undefined' })
})

it('keeps native injection local to the build that installed it', async () => {
  const ctx = createUnimport({ imports: [{ name: 'helper', from: '/utils.js' }], virtualImports: [] })
  const inject = vi.spyOn(ctx, 'injectImports')
  const plugin = TransformPlugin({ ctx, options: { nativeInject: true } }).vite()
  const config = {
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

  const value = await evalBuild({
    ...config,
    plugins: [{
      name: 'nested-plugins',
      options: input => ({ ...input, plugins: [input.plugins] }),
      async buildStart () {
        await evalBuild(config)
        expect(inject.mock.calls.some(([, id]) => id === '/entry.js')).toBe(false)
      },
    }, ...config.plugins],
  })
  expect(value).toBe('helper')
})
