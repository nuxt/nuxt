import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { compileRoutes } from 'fetchdts/compiler'
import type { Route } from 'fetchdts/compiler'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { ALL_METHODS, buildServerRoutes } from '../src/core/utils/server-routes'

/**
 * What it costs TypeScript to resolve a `$fetch` call against the generated route types.
 *
 * This aims to pin the current behaviour - that the cost of calling `$fetch` doesn't increase with
 * the number of routes.
 *
 * The program under measurement imports the signatures Nuxt ships and points `#build/server-routes`
 * at a module the route compiler emitted, so it should catch a regression in either.
 */

const repoRoot = resolve(import.meta.dirname, '../../..')
const workspace = join(repoRoot, 'node_modules/.cache/typed-fetch-budget')
const typesModule = join(repoRoot, 'packages/nuxt/src/app/types/fetch.ts')

// the program sits under `node_modules`, where pnpm's layout does not resolve the packages the
// types import, so each is mapped to the copy `nuxt` itself resolves
const nuxtRequire = createRequire(join(repoRoot, 'packages/nuxt/package.json'))
const dependencies = Object.fromEntries(['fetchdts', 'ofetch'].map((name) => {
  const declaration = nuxtRequire.resolve(name).replace(/\.mjs$/, '.d.mts')
  // a mapping that misses leaves the import as `any`, which resolves nothing and measures as fast
  if (!existsSync(declaration)) { throw new Error(`could not find the declarations for \`${name}\` at ${declaration}`) }
  return [name, [declaration]]
}))

/** A mix weighted the way an app's routes are: mostly static, some parameterised. */
function routeSet (count: number) {
  const routes: Route[] = []
  /** What a call site writes to reach each route, and the response it must resolve to. */
  const sites: Array<{ path: string, response: string }> = []

  for (let i = 0; i < count; i++) {
    const segments: Route['segments'] = [{ type: 'static', value: '/api' }, { type: 'static', value: `/group${i % 8}` }, { type: 'static', value: `/route${i}` }]
    const dynamic = i % 5 === 0
    if (dynamic) { segments.push({ type: 'dynamic' }) }
    routes.push({ segments, metadata: { GET: { responseType: `{ id: ${i} }` } } })
    sites.push({ path: `/api/group${i % 8}/route${i}${dynamic ? '/abc' : ''}`, response: `{ id: ${i} }` })
  }

  return { routes, sites }
}

interface ProgramOptions {
  strict?: boolean
  strictFetchPaths?: boolean
  /** Module-level source appended to the program. */
  source?: string[]
  /** Whether the program resolves `#app`, so that the source can import the composables. */
  composables?: boolean
}

const appDir = join(repoRoot, 'packages/nuxt/src/app')

function program ({ routes, sites }: ReturnType<typeof routeSet>, calls: number, { strict = true, strictFetchPaths = true, source = [], composables = false }: ProgramOptions = {}) {
  rmSync(workspace, { recursive: true, force: true })
  mkdirSync(workspace, { recursive: true })

  writeFileSync(join(workspace, 'server-routes.ts'), [
    compileRoutes([{ routes }], { name: 'GeneratedServerRoutes', moduleSpecifier: 'fetchdts', resolveAgainst: 'ServerRoutes' }).code,
    'import type { TypedFetchResolvedMeta } from \'fetchdts\'',
    'export type Meta<Path_, Method extends AnyHTTPMethod | \'\' = \'\'> = TypedFetchResolvedMeta<ServerRoutes, Path_, Method>',
    'interface ServerRoutes extends GeneratedServerRoutes {}',
    `export type StrictFetchPaths = ${strictFetchPaths}`,
  ].join('\n'))

  const callSites = sites.slice(0, calls).map((site, i) => [
    `const r${i} = await $fetch('${site.path}')`,
    `exact<typeof r${i}, ${site.response}>()`,
  ].join('\n'))

  writeFileSync(join(workspace, 'calls.ts'), [
    `import type { TypedFetch } from '${typesModule}'`,
    'type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false',
    // the mismatch has to be an argument the call cannot supply: a `never` *return* type is not an
    // error at the call site, so an assertion written that way checks nothing
    'declare function exact<A, B> (...mismatch: Exact<A, B> extends true ? [] : [never]): void',
    'declare const $fetch: TypedFetch',
    'export async function calls () {',
    ...callSites,
    '}',
    ...source,
  ].join('\n'))

  writeFileSync(join(workspace, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      strict,
      noEmit: true,
      skipLibCheck: true,
      module: 'preserve',
      moduleResolution: 'bundler',
      target: 'es2022',
      allowImportingTsExtensions: true,
      types: [],
      lib: ['es2023', 'dom', ...composables ? ['dom.iterable', 'webworker'] : []],
      paths: {
        '#build/server-routes': ['./server-routes.ts'],
        ...composables ? { '#app': [join(appDir, 'index')], '#app/*': [join(appDir, '*')], 'nuxt/app': [join(appDir, 'index')], '#unhead/composables': [join(repoRoot, 'packages/nuxt/src/head/runtime/composables')] } : {},
        ...dependencies,
      },
      ...composables ? { noUncheckedIndexedAccess: true, verbatimModuleSyntax: true, isolatedModules: true, moduleDetection: 'force', allowJs: true, resolveJsonModule: true, esModuleInterop: true } : {},
    },
    include: ['./calls.ts', ...composables ? [join(repoRoot, 'packages/nuxt/src/build-stubs.d.ts')] : []],
  }))

  const out = execFileSync(process.execPath, [nuxtRequire.resolve('typescript/bin/tsc'), '-p', join(workspace, 'tsconfig.json'), '--extendedDiagnostics'], { cwd: repoRoot, encoding: 'utf8' })
  const instantiations = Number(/^Instantiations:\s+(\d+)$/m.exec(out)?.[1])
  expect(instantiations, out).toBeGreaterThan(0)
  return instantiations
}

describe('the cost of resolving a typed `$fetch` call', () => {
  it('does not grow with the route set, and stays within budget per call site', () => {
    const calls = 25
    const small = routeSet(50)
    const large = routeSet(500)

    const perCallSmall = (program(small, calls) - program(small, 0)) / calls
    const perCallLarge = (program(large, calls) - program(large, 0)) / calls

    // an exact-match table for the fully static paths is what keeps this flat; a walk over the
    // route tree would not, and is how the implementation this replaced ran out of instantiations
    expect(perCallLarge / perCallSmall).toBeLessThan(1.5)

    // ~534 as merged. The ceiling catches a doubling rather than drift, so that a TypeScript
    // upgrade moving the number by a few per cent does not fail the build
    expect(perCallLarge).toBeLessThan(1000)
  }, 300_000)
})

describe('a typed `$fetch` wrapped or called with a response type it names', () => {
  const source = [
    `import type { FetchOptions } from '${typesModule}'`,
    'export function post<T> (url: string, body: Record<string, unknown>) { return $fetch<T>(url, { method: \'POST\', body }) }',
    'export function external<T> (url: string, options: FetchOptions = {}) { return $fetch<T>(url, options) }',
    'export const postOptions: FetchOptions = { method: \'POST\', body: { a: 1 }, query: { a: 1 }, headers: { a: \'b\' } }',
    'import type { FetchOptions as OFetchOptions } from \'ofetch\'',
    '// @ts-expect-error ofetch\'s `FetchOptions` types `method` as a plain `string`',
    'export function viaOfetch<T> (url: string, options: OFetchOptions) { return $fetch<T>(url, options) }',
    'export const api = $fetch.create({ headers: { \'x-client\': \'app\' } })',
    'export const viaInstance = () => api(\'/api/group1/route1\')',
    'export const request = () => $fetch(new Request(\'https://example.com\'))',
    'export async function named (url: string) {',
    '  await $fetch<unknown>(url, { method: \'PUT\' })',
    '  await $fetch<{ id?: number }>(url, { method: \'POST\' })',
    '  await $fetch<{}>(url, { method: \'POST\' })',
    '}',
  ]

  it.each([
    { strict: true, strictFetchPaths: true },
    { strict: true, strictFetchPaths: false },
    { strict: false, strictFetchPaths: true },
    { strict: false, strictFetchPaths: false },
  ])('compiles against a large route set with a catch-all that validates a body (strict: $strict, strictFetchPaths: $strictFetchPaths)', (options) => {
    const set = routeSet(50)
    set.routes.push({ segments: [{ type: 'wildcard' }], metadata: { POST: { responseType: '{ proxied: true }', bodyType: '{ target: string }' } } })
    // ~3k as merged; the ceiling catches the options of two calls being related by measuring their
    // variance, which costs ~200k and more as the route set grows
    expect(program(set, 0, { ...options, source })).toBeLessThan(50_000)
  }, 60_000)

  it('compiles a wrapper generic over the request that passes its options through', () => {
    const set = routeSet(50)
    set.routes.push({ segments: [{ type: 'wildcard' }], metadata: { POST: { responseType: '{ proxied: true }', bodyType: '{ target: string }' } } })
    const wrapper = [
      `import type { AnyServerRouteMethod, TypedFetchOptions } from '${typesModule}'`,
      'export function api<R extends string, M extends AnyServerRouteMethod = \'get\'> (request: R, options?: TypedFetchOptions<R, M>) { return $fetch(request, options) }',
    ]
    expect(program(set, 0, { strictFetchPaths: false, source: wrapper })).toBeLessThan(50_000)
  }, 60_000)
})

describe('the options of `useFetch` read through its own signature', () => {
  it('compiles against a large route set', () => {
    const source = [
      `import type { UseFetch } from '${join(appDir, 'composables/fetch.ts')}'`,
      'declare const useFetch: UseFetch',
      'export type Options = Parameters<typeof useFetch>[1]',
    ]
    // ~410k as merged, nearly all of it checking the composables themselves; measuring the variance
    // of `UseFetchOptions` instead of declaring it costs over 5M with this route set
    expect(program(routeSet(50), 0, { source, composables: true })).toBeLessThan(1_000_000)
  }, 120_000)
})

describe('looking up custom server route metadata by path and HTTP method', () => {
  it('resolves custom metadata for static, dynamic, missing, and un-narrowed routes', () => {
    const metaWorkspace = join(repoRoot, 'node_modules/.cache/custom-route-metadata-types')
    rmSync(metaWorkspace, { recursive: true, force: true })
    mkdirSync(metaWorkspace, { recursive: true })

    const set = routeSet(5)
    set.routes.push(
      {
        segments: [{ type: 'static', value: '/api' }, { type: 'static', value: '/articles' }],
        metadata: {
          GET: { responseType: '{ items: string[] }' },
          POST: { responseType: '{ id: number }', invalidatesType: 'readonly [\'articles\']' } as Record<string, string>,
        },
      },
      {
        segments: [{ type: 'static', value: '/api' }, { type: 'static', value: '/users' }, { type: 'dynamic' }],
        metadata: {
          POST: { responseType: '{ ok: true }', invalidatesType: 'readonly [\'users\']' } as Record<string, string>,
        },
      },
    )

    writeFileSync(join(metaWorkspace, 'server-routes.ts'), [
      compileRoutes([{ routes: set.routes }], { name: 'GeneratedServerRoutes', moduleSpecifier: 'fetchdts', resolveAgainst: 'ServerRoutes' }).code,
      'import type { TypedFetchResolvedMeta } from \'fetchdts\'',
      'export type Meta<Path_, Method extends AnyHTTPMethod | \'\' = \'\'> = TypedFetchResolvedMeta<ServerRoutes, Path_, Method>',
      'interface ServerRoutes extends GeneratedServerRoutes {}',
      'export type StrictFetchPaths = true',
    ].join('\n'))

    writeFileSync(join(metaWorkspace, 'calls.ts'), [
      'import type { DeclaredServerRouteMetadata, TypedServerRouteMetadata } from \'#app/types/fetch\'',
      'import type { GeneratedServerRoutes } from \'#build/server-routes\'',
      'type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false',
      'declare function exact<A, B> (...mismatch: Exact<A, B> extends true ? [] : [never]): void',
      'type StaticField = TypedServerRouteMetadata<\'/api/articles\', \'post\', \'invalidates\'>',
      'exact<StaticField, readonly [\'articles\']>()',
      'type UpperMethodFull = TypedServerRouteMetadata<\'/api/articles\', \'POST\'>[\'invalidates\']',
      'exact<UpperMethodFull, readonly [\'articles\']>()',
      'type DynamicField = TypedServerRouteMetadata<\'/api/users/42\', \'post\', \'invalidates\'>',
      'exact<DynamicField, readonly [\'users\']>()',
      'type MissingFieldFallback = TypedServerRouteMetadata<\'/api/articles\', \'get\', \'invalidates\', readonly []>',
      'exact<MissingFieldFallback, readonly []>()',
      'type MissingFieldDefault = TypedServerRouteMetadata<\'/api/articles\', \'get\', \'invalidates\'>',
      'exact<MissingFieldDefault, never>()',
      'type RuntimePathFallback = TypedServerRouteMetadata<string, \'post\', \'invalidates\', readonly []>',
      'exact<RuntimePathFallback, readonly []>()',
      'type DeclaredField = DeclaredServerRouteMetadata<GeneratedServerRoutes, \'/api/articles\', \'post\', \'invalidates\'>',
      'exact<DeclaredField, readonly [\'articles\']>()',
    ].join('\n'))

    writeFileSync(join(metaWorkspace, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        module: 'preserve',
        moduleResolution: 'bundler',
        target: 'es2022',
        allowImportingTsExtensions: true,
        types: [],
        lib: ['es2023', 'dom'],
        paths: {
          '#build/server-routes': ['./server-routes.ts'],
          '#app/types/fetch': [join(appDir, 'types/fetch.ts')],
          ...dependencies,
        },
      },
      include: ['./calls.ts'],
    }))

    const out = execFileSync(process.execPath, [nuxtRequire.resolve('typescript/bin/tsc'), '-p', join(metaWorkspace, 'tsconfig.json')], { cwd: repoRoot, encoding: 'utf8' })
    expect(out).toBe('')
  }, 60_000)

  it('rejects unserved methods with default metadata and excludes built-in fields from ServerRouteMetadata', () => {
    const guardWorkspace = join(repoRoot, 'node_modules/.cache/custom-route-metadata-guards')
    rmSync(guardWorkspace, { recursive: true, force: true })
    mkdirSync(guardWorkspace, { recursive: true })

    const routes = buildServerRoutes([
      {
        segments: [{ type: 'static', value: '/api/only-get' }],
        routes: ['/api/only-get'],
        handlers: { get: ['/project/server/api/only-get.get.ts'] },
        metadata: {
          [ALL_METHODS]: { cacheGroup: '\'public\'' } as Record<string, string>,
        },
      },
    ], '/project/.nuxt')

    // avoid failing the emitted import check against missing handler file
    routes[0]!.metadata!.GET!.responseType = '{ ok: true }'

    writeFileSync(join(guardWorkspace, 'server-routes.ts'), [
      compileRoutes([{ routes }], { name: 'GeneratedServerRoutes', moduleSpecifier: 'fetchdts', resolveAgainst: 'ServerRoutes' }).code,
      'import type { TypedFetchResolvedMeta } from \'fetchdts\'',
      'export type Meta<Path_, Method extends AnyHTTPMethod | \'\' = \'\'> = TypedFetchResolvedMeta<ServerRoutes, Path_, Method>',
      'interface ServerRoutes extends GeneratedServerRoutes {}',
      'export type StrictFetchPaths = true',
    ].join('\n'))

    const schemaEntry = join(repoRoot, 'packages/schema/src/index.ts').replace(/\\/g, '/')
    const typesEntry = typesModule.replace(/\\/g, '/')
    writeFileSync(join(guardWorkspace, 'calls.ts'), [
      `import type { ServerRouteMetadata } from '${schemaEntry}'`,
      `import type { TypedFetch, TypedServerRouteMetadata } from '${typesEntry}'`,
      'declare module \'@nuxt/schema\' {',
      '  interface ServerRouteMetadataExtensions {',
      '    response: string',
      '    body: string',
      '    query: string',
      '    headers: string',
      '    invalidates: readonly string[]',
      '  }',
      '}',
      'declare const $fetch: TypedFetch',
      'export async function check () {',
      '  await $fetch(\'/api/only-get\')',
      '  // @ts-expect-error metadata-only default must not make unserved methods valid',
      '  await $fetch(\'/api/only-get\', { method: \'DELETE\' })',
      '}',
      'export const cacheGroup: TypedServerRouteMetadata<\'/api/only-get\', \'get\', \'cacheGroup\'> = \'public\'',
      'export const validMeta: ServerRouteMetadata = { invalidates: \'readonly ["a"]\' }',
      '// @ts-expect-error built-in endpoint fields are excluded from custom metadata',
      'export const invalidResponseMeta: ServerRouteMetadata = { response: \'string\' }',
      '// @ts-expect-error built-in endpoint fields are excluded from custom metadata',
      'export const invalidBodyMeta: ServerRouteMetadata = { body: \'string\' }',
    ].join('\n'))

    writeFileSync(join(guardWorkspace, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        module: 'preserve',
        moduleResolution: 'bundler',
        target: 'es2022',
        allowImportingTsExtensions: true,
        types: [],
        lib: ['es2023', 'dom'],
        paths: {
          '#build/server-routes': ['./server-routes.ts'],
          '#app/types/fetch': [join(appDir, 'types/fetch.ts')],
          '@nuxt/schema': [join(repoRoot, 'packages/schema/src/index.ts')],
          ...dependencies,
        },
      },
      include: ['./calls.ts'],
    }))

    const out = execFileSync(process.execPath, [nuxtRequire.resolve('typescript/bin/tsc'), '-p', join(guardWorkspace, 'tsconfig.json')], { cwd: repoRoot, encoding: 'utf8' })
    expect(out).toBe('')
  }, 60_000)
})
