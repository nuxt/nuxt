import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import { defineNuxtModule } from '@nuxt/kit'
import { withDiagnostics } from '../../../test/capture-console.ts'
import { loadNuxt } from '../src/index.ts'
import { defineKeyedFunctionFactory } from '../src/compiler/runtime'
import { findSFCScriptBlocks, parseStaticExportIdentifiers, parseStaticFunctionCall } from '../src/core/utils/parse-utils.ts'
import type { FunctionCallMetadata } from '../src/core/utils/parse-utils.ts'
import { createScanPluginContext } from '../src/compiler/utils.ts'
import * as oxcWalker from 'oxc-walker'
import { ScopeTracker, parseAndWalk } from 'oxc-walker'

vi.mock('oxc-walker', async importOriginal => ({ ...await importOriginal() }))

function transformFactory<T extends (...args: any[]) => any> (factory: T): T {
  return (factory as unknown as { __nuxt_factory: T }).__nuxt_factory
}

describe('defineKeyedFunctionFactory', () => {
  const fn = (a: string, b: number): string => {
    return `${a}-${b}-value`
  }

  it('should produce factory that throws when not transformed', () => {
    const factory = defineKeyedFunctionFactory({
      name: 'createUseFetch',
      factory: fn,
    })

    withDiagnostics(() => {
      expect(() => factory('a', 1)).toThrowErrorMatchingInlineSnapshot(`[NUXT_E1007: https://nuxt.com/docs/5.x/errors/e1007]`)
    }, 'NUXT_E1007')
  })

  it('should expose the factory function on a non-enumerable `__nuxt_factory` property', () => {
    const factory = defineKeyedFunctionFactory({
      name: 'createUseFetch',
      factory: fn,
    })

    expect(Object.getOwnPropertyDescriptor(factory, '__nuxt_factory')?.enumerable).toBe(false)
    expect(Object.keys(factory)).not.toContain('__nuxt_factory')
    expect(transformFactory(factory)).toBe(fn)
    expect(transformFactory(factory)('a', 1)).toBe('a-1-value')

    const errorFactory = defineKeyedFunctionFactory({
      name: 'errorFactory',
      factory: () => { throw new Error('Factory error') },
    })
    expect(() => transformFactory(errorFactory)()).toThrow('Factory error')
  })

  it('should preserve parameter and return types', () => {
    type Args = [id: string, label: string, options?: { silent?: boolean }]
    type Ret = { id: number, label: string, ok: true }

    const fn = (..._args: Args): Ret => {
      return undefined as unknown as Ret
    }

    const factory = defineKeyedFunctionFactory({
      name: 'createUseFetch',
      factory: fn,
    })

    expectTypeOf(factory).not.toBeAny()
    expectTypeOf(factory).toEqualTypeOf<typeof fn>()
    expectTypeOf(factory).parameters.toEqualTypeOf<Args>()
    expectTypeOf(factory).returns.toEqualTypeOf<Ret>()
  })

  it('should work with generics in the real factory', () => {
    const fn = <T extends { id: string }>(entity: T, flag: boolean) => {
      return { entity, flag, kind: 'ok' as const }
    }

    const generic = defineKeyedFunctionFactory({
      name: 'createGeneric',
      factory: fn,
    })

    expectTypeOf(generic).toBeCallableWith({ id: 'x' }, true)
    expectTypeOf(generic).parameter(0).toEqualTypeOf<{ id: string }>()

    const transformed = transformFactory(generic)
    expectTypeOf(transformed<{ id: 'a' }>({ id: 'a' }, true)).toMatchObjectType<{ entity: { id: 'a' }, flag: boolean, kind: 'ok' }>()
  })
})

describe('createScanPluginContext', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should parse once and share the result between walks', () => {
    const parseAndWalk = vi.spyOn(oxcWalker, 'parseAndWalk')
    const walk = vi.spyOn(oxcWalker, 'walk')
    const context = createScanPluginContext('const a: number = 1', 'file.ts')

    const scopeTracker = new ScopeTracker()
    const declarations: string[] = []
    const first = context.walkParsed({
      scopeTracker,
      enter (node) {
        if (node.type === 'Identifier') {
          declarations.push(`${node.name}:${scopeTracker.getDeclaration(node.name)?.type}`)
        }
      },
    })
    expect(declarations).toEqual(['a:Variable'])

    const types: string[] = []
    const second = context.walkParsed({ enter: node => types.push(node.type) })
    expect(second).toBe(first)
    expect(types).toContain('VariableDeclarator')
    expect(parseAndWalk).toHaveBeenCalledTimes(1)
    expect(walk).toHaveBeenCalledTimes(1)
  })
})

describe('parseStaticFunctionCall', () => {
  function getParsedFunctionCalls (code: string, functions: RegExp): FunctionCallMetadata[] {
    const results: FunctionCallMetadata[] = []

    parseAndWalk(code, 'file.ts', {
      enter (node) {
        if (node.type !== 'CallExpression' && node.type !== 'ChainExpression') {
          return
        }
        const res = parseStaticFunctionCall(node, functions)
        if (res) {
          results.push(res)
          this.skip()
        }
      },
    })

    return results
  }

  function getFirstParsedFunctionCall (code: string, functions: RegExp): FunctionCallMetadata | null {
    return getParsedFunctionCalls(code, functions)[0] ?? null
  }

  function describeNode (node: FunctionCallMetadata['node']) {
    if (node.type === 'Identifier') { return node.name }
    if (node.type === 'MemberExpression') { return `[${node.property.type === 'Literal' ? node.property.value : ''}]` }
    return node.type
  }

  it.each([
    ['useFetch(\'key\')', 'useFetch', null, 'useFetch'],
    ['useFetch()', 'useFetch', null, 'useFetch'],
    ['factories.createUseFetch()', 'createUseFetch', 'factories', 'createUseFetch'],
    ['factories[\'createUseFetch\']()', 'createUseFetch', 'factories', '[createUseFetch]'],
    ['factories?.createUseFetch?.()', 'createUseFetch', 'factories', 'createUseFetch'],
    ['factories?.[\'createUseFetch\']?.()', 'createUseFetch', 'factories', '[createUseFetch]'],
    ['factories?.[\'createUseFetch\']()', 'createUseFetch', 'factories', '[createUseFetch]'],
    ['async function f(){ return await createUseFetch() }', 'createUseFetch', null, 'createUseFetch'],
    ['async function f(){ return await factories?.createUseFetch?.() }', 'createUseFetch', 'factories', 'createUseFetch'],
    ['const s = `${factories.createUseFetch()}`', 'createUseFetch', 'factories', 'createUseFetch'],
    ['const y = (factories.createUseFetch())(\'key\')', 'createUseFetch', 'factories', 'createUseFetch'],
    ['(createUseFetch)()', 'createUseFetch', null, 'ParenthesizedExpression'],
    ['(createUseFetch)?.()', 'createUseFetch', null, 'ParenthesizedExpression'],
    ['(factories.createUseFetch)?.()', 'createUseFetch', 'factories', 'ParenthesizedExpression'],
    ['(createUseFetch as any)()', 'createUseFetch', null, 'ParenthesizedExpression'],
    ['(factories as any).createUseFetch()', 'createUseFetch', 'factories', 'createUseFetch'],
    ['(factories.createUseFetch as any)()', 'createUseFetch', 'factories', 'ParenthesizedExpression'],
    ['(createUseFetch!)()', 'createUseFetch', null, 'ParenthesizedExpression'],
    ['(factories!).createUseFetch()', 'createUseFetch', 'factories', 'createUseFetch'],
    ['(factories.createUseFetch!)()', 'createUseFetch', 'factories', 'ParenthesizedExpression'],
    ['(<any>createUseFetch)()', 'createUseFetch', null, 'ParenthesizedExpression'],
    ['(<any>factories).createUseFetch()', 'createUseFetch', 'factories', 'createUseFetch'],
    ['(<any>factories.createUseFetch)()', 'createUseFetch', 'factories', 'ParenthesizedExpression'],
    ['class C{ static createUseFetch(){} } C.createUseFetch()', 'createUseFetch', 'C', 'createUseFetch'],
    ['createUseFetch?.()', 'createUseFetch', null, 'createUseFetch'],
  ])('should parse `%s`', (code, name, namespace, node) => {
    const result = getFirstParsedFunctionCall(code, /createUseFetch|useFetch/)
    expect(result && { name: result.name, namespace: result.namespace, node: describeNode(result.node), call: result.callExpression.type })
      .toEqual({ name, namespace, node, call: 'CallExpression' })
  })

  it.each([
    [/^createUseFetch$/, 'factories.createUseFetch()', 1],
    [/createUseFetch/g, 'createUseFetch(); factories.createUseFetch(); factories[\'createUseFetch\']()', 3],
  ])('should match with filter %s', (filter, code, count) => {
    expect(getParsedFunctionCalls(code, filter).map(r => r.name)).toEqual(Array.from({ length: count }, () => 'createUseFetch'))
  })

  it.each([
    'createUseFetchX(); factories.createUseFetchX(); factories[\'createUseFetchX\']()',
    'fn(); other();',
    'const x = getFactory().createUseFetch()',
    'const x = pkg.factories.createUseFetch()',
    'const x = (ok ? factories.createUseFetch : noop)()',
    '(0, createUseFetch)()',
    '(ok && createUseFetch)()',
    '(ok ? createUseFetch : other)()',
    'this.createUseFetch()',
    'class A extends B { m(){ super.createUseFetch() } }',
    'class X{ #createUseFetch(){}; f(obj){ obj.#createUseFetch() } }',
    'const x = factories[`createUseFetch`]()',
    'const x = factories["create" + "UseFetch"]()',
    'const x = createUseFetch`tagged`',
    'const x = new createUseFetch()',
    'async function f(){ return import(\'createUseFetch\') }',
    'pkg?.factories?.createUseFetch()',
    'createUseFetch.bind(null)()',
    'createUseFetch.call(null)',
  ])('should not parse `%s`', (code) => {
    expect(getFirstParsedFunctionCall(code, /\bcreateUseFetch\b/)).toBeNull()
  })
})

describe('findSFCScriptBlocks', () => {
  it('should find each script block with its attributes and content offset', () => {
    const sfc = `<template><scripts /></template>\n<script lang="ts">const a = 1</script>\n<script setup>\nconst b = 2\n</script >`
    const blocks = findSFCScriptBlocks(sfc)
    expect(blocks.map(({ attrs, content }) => ({ attrs, content }))).toEqual([
      { attrs: ' lang="ts"', content: 'const a = 1' },
      { attrs: ' setup', content: '\nconst b = 2\n' },
    ])
    for (const block of blocks) {
      expect(sfc.slice(block.start, block.start + block.content.length)).toBe(block.content)
    }
  })
})

describe('parseStaticExportIdentifiers', () => {
  function getAllParsedExports (code: string, exportedNameFilter?: RegExp) {
    const results: string[] = []

    parseAndWalk(code, 'file.ts', {
      enter (node) {
        if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration' || node.type === 'TSExportAssignment') {
          results.push(...parseStaticExportIdentifiers(node, exportedNameFilter).map(e => e.localName === e.exportedName ? e.localName : `${e.localName} as ${e.exportedName}`))
        }
      },
    })

    return results
  }

  it('should handle named exports', () => {
    const code = `
      export const a = 1
      export let b = 1
      export var c = 1
      export function d() {}
      export class E {}
      const f = 'f'
      export const foo = () => {}, bar = () => {}
      export const baz = (arg1) => {}
      export { f }
      const g = 'g'
      const h = 'h'
      export { g as renamed, h as default }
    `
    expect(getAllParsedExports(code)).toEqual(['a', 'b', 'c', 'd', 'E', 'foo', 'bar', 'baz', 'f', 'g as renamed', 'h as default'])
  })

  it('should filter named exports by exported name', () => {
    const code = `
      export const a = 1
      export const _a = 1
      export let b = 1
      export let _b = 1
      export var c = 1
      export var _c = 1
      export function d() {}
      export function _d() {}
      export class E {}
      export class _E {}
      const f = 'f'
      const _f = 'f'
      export const foo = () => {}, bar = () => {}
      export const _foo = () => {}, _bar = () => {}
      export { f }
      export { _f }
      const g = 'g'
      const _g = 'g'
      export { _g as renamed }
      export { g as _renamed }
    `
    expect(getAllParsedExports(code, /^(?!_).+/)).toEqual(['a', 'b', 'c', 'd', 'E', 'foo', 'bar', 'f', '_g as renamed'])
  })

  it('should filter with a global regex', () => {
    expect(getAllParsedExports('export const foo = 1, bar = 2\nexport { foo as baz }', /^(?:foo|bar|baz)$/g)).toEqual(['foo', 'bar', 'foo as baz'])
  })

  it.each([
    ['export default function foo() {}', ['foo as default']],
    ['export default class Foo {}', ['Foo as default']],
    ['export default () => {}', []],
    ['const foo = \'foo\'; export default foo', ['foo as default']],
    ['const foo = \'foo\'; export = foo', ['foo as default']],
  ])('should handle default export `%s`', (code, expected) => {
    expect(getAllParsedExports(code)).toEqual(expected)
  })

  it.each([
    ['const _default = \'default\'; export { _default as default }', '_default'],
    ['function _foo() {}; export default _foo', '_foo'],
    ['class _Bar {}; export default _Bar', '_Bar'],
    ['export default function _baz() {}', '_baz'],
  ])('should not filter default export `%s` by its local name', (code, local) => {
    expect(getAllParsedExports(code, /^(?!_).+/)).toEqual([`${local} as default`])
  })

  it.each([
    ['unsupported exports', `
      export const { a, b } = obj
      export const [x, y] = arr
      export default 42
      export { a + b as sum }
      export * from 'module'
      export { a } from 'module'
    `],
    ['non-export nodes', `
      import { x } from 'module'
      const a = 1
      function f() {}
      class C {}
    `],
    ['type exports', `
      export type T = { a: number }
      export interface I { b: string }
      type U = number | string
      export type { U }
      export type { U as V }
      export { type U }
      export { type U as V }
    `],
  ])('should ignore %s', (_, code) => {
    expect(getAllParsedExports(code)).toEqual([])
  })
})

describe('nuxt:compiler keyed function options compatibility', () => {
  it('applies config entries and module setup mutations from both old and new spellings', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-keyed-options-')))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'app/composables'), { recursive: true })
    mkdirSync(join(dir, 'app/factories'), { recursive: true })
    writeFileSync(join(dir, 'nuxt.config.ts'), 'export default {}')
    for (const file of ['composables/cfg-legacy.ts', 'composables/cfg-new.ts', 'composables/mod-legacy.ts', 'composables/mod-legacy-reassign.ts', 'composables/mod-new.ts']) {
      writeFileSync(join(dir, 'app', file), 'export {}')
    }
    writeFileSync(join(dir, 'app/composables/factories.ts'), [
      `import { createLegacyFactory } from '~/factories/legacy'`,
      `import { createNewFactory } from '~/factories/new'`,
      `import { createModuleLegacyFactory } from '~/factories/mod-legacy'`,
      `import { createModuleNewFactory } from '~/factories/mod-new'`,
      `export const useFromLegacyFactory = createLegacyFactory()`,
      `export const useFromNewFactory = createNewFactory()`,
      `export const useFromModuleLegacyFactory = createModuleLegacyFactory()`,
      `export const useFromModuleNewFactory = createModuleNewFactory()`,
    ].join('\n'))

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    const legacyModule = defineNuxtModule({
      setup (_options, nuxt) {
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        nuxt.options.optimization.keyedComposables.push({
          name: 'useModuleLegacyPush',
          source: '~/composables/mod-legacy',
          argumentLength: 2,
        })
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        nuxt.options.optimization.keyedComposables = [
          // eslint-disable-next-line @typescript-eslint/no-deprecated
          ...nuxt.options.optimization.keyedComposables.filter(f => f.name !== 'callOnce'),
          { name: 'useModuleLegacyReassign', source: '~/composables/mod-legacy-reassign', argumentLength: 2 },
        ]
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        nuxt.options.optimization.keyedComposableFactories.push({
          name: 'createModuleLegacyFactory',
          source: '~/factories/mod-legacy',
          argumentLength: 2,
        })
      },
    })

    const newModule = defineNuxtModule({
      setup (_options, nuxt) {
        nuxt.options.optimization.keyedFunctions.push({
          name: 'useModuleNewPush',
          source: '~/composables/mod-new',
          argumentLength: 2,
        })
        nuxt.options.optimization.keyedFunctionFactories = [
          ...nuxt.options.optimization.keyedFunctionFactories,
          { name: 'createModuleNewFactory', source: '~/factories/mod-new', argumentLength: 2 },
        ]
      },
    })

    const nuxt = await loadNuxt({
      cwd: dir,
      ready: true,
      overrides: {
        dev: true,
        experimental: { componentIslands: false },
        modules: [legacyModule, newModule],
        optimization: {
          keyedComposables: [{ name: 'useConfigLegacy', source: '~/composables/cfg-legacy', argumentLength: 2 }],
          keyedFunctions: [{ name: 'useConfigNew', source: '~/composables/cfg-new', argumentLength: 2 }],
          keyedComposableFactories: [{ name: 'createLegacyFactory', source: '~/factories/legacy', argumentLength: 2 }],
          keyedFunctionFactories: [{ name: 'createNewFactory', source: '~/factories/new', argumentLength: 2 }],
        },
      },
    })
    onTestFinished(() => nuxt.close())

    await nuxt.runWithContext(() => nuxt.callHook('build:before'))

    const viteConfig: { plugins: any[] } = { plugins: [] }
    await nuxt.runWithContext(() => nuxt.callHook('vite:extend', { nuxt, config: viteConfig as any }))

    const keyedFunctionsPlugin = viteConfig.plugins.flat().find((p: any) => p?.name === 'nuxt:compiler:keyed-functions')
    expect(keyedFunctionsPlugin).toBeDefined()

    const transform = keyedFunctionsPlugin.transform.handler as (code: string, id: string) => Promise<{ code: string } | undefined>
    const callerId = join(dir, 'app/pages/index.ts')

    for (const [fn, source] of [
      ['useConfigLegacy', '~/composables/cfg-legacy'],
      ['useConfigNew', '~/composables/cfg-new'],
      ['useModuleLegacyPush', '~/composables/mod-legacy'],
      ['useModuleLegacyReassign', '~/composables/mod-legacy-reassign'],
      ['useModuleNewPush', '~/composables/mod-new'],
      ['useFromLegacyFactory', '~/composables/factories.ts'],
      ['useFromNewFactory', '~/composables/factories.ts'],
      ['useFromModuleLegacyFactory', '~/composables/factories.ts'],
      ['useFromModuleNewFactory', '~/composables/factories.ts'],
    ]) {
      const result = await transform(`import { ${fn} } from '${source}'\n${fn}('a')`, callerId)
      expect(result?.code, `expected key injection for ${fn}`).toContain('/* nuxt-injected */')
    }

    const removedDefault = await transform(`import { callOnce } from '#app/composables/once'\ncallOnce(() => {})`, callerId)
    expect(removedDefault).toBeUndefined()

    const factoriesPlugin = viteConfig.plugins.flat().find((p: any) => p?.name === 'nuxt:compiler:keyed-function-factories')
    expect(factoriesPlugin).toBeDefined()
    const transformFactory = factoriesPlugin.transform.handler as (code: string, id: string) => Promise<{ code: string } | undefined>
    for (const [factory, source] of [
      ['createLegacyFactory', '~/factories/legacy'],
      ['createNewFactory', '~/factories/new'],
      ['createModuleLegacyFactory', '~/factories/mod-legacy'],
      ['createModuleNewFactory', '~/factories/mod-new'],
    ]) {
      const result = await transformFactory(`import { ${factory} } from '${source}'\nexport const useX = ${factory}()`, join(dir, 'app/composables/factories.ts'))
      expect(result?.code, `expected factory transform for ${factory}`).toContain(`${factory}.__nuxt_factory()`)
    }

    const warnings = warn.mock.calls.map(c => String(c[0])).join('\n')
    expect(warnings).toContain('NUXT_B5054')
    expect(warnings).not.toContain('NUXT_B1009')
  })
})
