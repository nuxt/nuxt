import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import ts from 'typescript'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Nuxt, ServerRouteHandler, ServerRouteInfo, ServerRouteMetadata, ServerRouteSegment } from 'nuxt/schema'

import { ALL_METHODS, buildServerRoutes, collectPageRoutes, collectServerRoutes, emitServerRoutesModule, resolveServerRoutes } from '../src/core/utils/server-routes'

const dynamic = { type: 'dynamic' } as const
const wildcard = { type: 'wildcard' } as const
function path (value: string): ServerRouteSegment {
  return { type: 'static', value }
}

describe('collectServerRoutes', () => {
  it('groups handlers by route and method', () => {
    expect(collectServerRoutes([
      { segments: [path('/api/hey')], route: '/api/hey', method: 'get', handler: '/s/hey/index.get.ts' },
      { segments: [path('/api/hey')], route: '/api/hey', method: 'post', handler: '/s/hey/index.post.ts' },
    ])).toEqual([
      {
        segments: [path('/api/hey')],
        routes: ['/api/hey'],
        handlers: { get: ['/s/hey/index.get.ts'], post: ['/s/hey/index.post.ts'] },
      },
    ])
  })

  it('keys handlers without a method as answering every method', () => {
    expect(collectServerRoutes([
      { segments: [path('/api/hello')], handler: '/s/hello.ts' },
    ])).toEqual([
      { segments: [path('/api/hello')], routes: [], handlers: { [ALL_METHODS]: ['/s/hello.ts'] } },
    ])
  })

  it('normalises method case', () => {
    expect(collectServerRoutes([
      { segments: [path('/api/hey')], method: 'POST', handler: '/s/hey.post.ts' },
    ])[0]!.handlers).toEqual({ post: ['/s/hey.post.ts'] })
  })

  it('unions handlers that the router cannot tell apart', () => {
    const routes = collectServerRoutes([
      { segments: [path('/api/users'), dynamic], route: '/api/users/:id(\\d+)', method: 'get', handler: '/by-id.ts' },
      { segments: [path('/api/users'), dynamic], route: '/api/users/:slug([a-z]+)', method: 'get', handler: '/by-slug.ts' },
    ])

    expect(routes).toHaveLength(1)
    expect(routes[0]!.handlers).toEqual({ get: ['/by-id.ts', '/by-slug.ts'] })
    expect(routes[0]!.routes).toEqual(['/api/users/:id(\\d+)', '/api/users/:slug([a-z]+)'])
  })

  it('deduplicates a handler registered twice', () => {
    expect(collectServerRoutes([
      { segments: [path('/api/hey')], method: 'get', handler: '/a.ts' },
      { segments: [path('/api/hey')], method: 'get', handler: '/a.ts' },
    ])[0]!.handlers).toEqual({ get: ['/a.ts'] })
  })

  it('preserves and merges inline handler metadata without adding an empty metadata object otherwise', () => {
    const routes = collectServerRoutes([
      { segments: [path('/api/articles')], method: 'post', handler: '/a.ts', metadata: { invalidates: 'readonly [\'articles\']' } as ServerRouteMetadata },
      { segments: [path('/api/articles')], method: 'post', handler: '/b.ts', metadata: { cacheGroup: '\'content\'' } as ServerRouteMetadata },
      { segments: [path('/api/plain')], method: 'get', handler: '/plain.ts' },
    ])

    expect(routes[0]!.metadata).toEqual({
      post: { invalidates: 'readonly [\'articles\']', cacheGroup: '\'content\'' },
    })
    expect('metadata' in routes[1]!).toBe(false)
  })

  it('keeps patterns apart when they match differently', () => {
    expect(collectServerRoutes([
      { segments: [path('/api/posts'), dynamic], method: 'get', handler: '/dynamic.ts' },
      { segments: [path('/api/posts/static')], method: 'get', handler: '/static.ts' },
      { segments: [path('/api/files'), wildcard], method: 'get', handler: '/wildcard.ts' },
      { segments: [path('/api/a'), dynamic, path('/b'), dynamic, path('/c')], method: 'get', handler: '/nested.ts' },
    ])).toHaveLength(4)
  })

  it('drops middleware and handlers without segments or a file', () => {
    expect(collectServerRoutes([
      { segments: [path('/api/logger')], handler: '/s/logger.ts', middleware: true },
      { segments: [], handler: '/s/orphan.ts' },
      { segments: [path('/api/no-file')], handler: '' },
    ])).toEqual([])
  })

  it('sorts routes and methods so unchanged projects regenerate unchanged types', () => {
    const handlers: ServerRouteHandler[] = [
      { segments: [path('/api/b')], method: 'post', handler: '/b.post.ts' },
      { segments: [path('/api/a')], method: 'get', handler: '/a.get.ts' },
      { segments: [path('/api/b')], method: 'get', handler: '/b.get.ts' },
    ]
    const first = collectServerRoutes(handlers)
    const second = collectServerRoutes([handlers[2]!, handlers[0]!, handlers[1]!])

    expect(first.map(r => r.segments)).toEqual([[path('/api/a')], [path('/api/b')]])
    expect(Object.keys(first[1]!.handlers)).toEqual(['get', 'post'])
    expect(second).toEqual(first)
  })
})

describe('resolveServerRoutes', () => {
  function fakeNuxt (contributed: ServerRouteHandler[]) {
    return {
      callHook: (name: string, routes: ServerRouteHandler[]) => {
        if (name === 'server:routes') { routes.push(...contributed) }
        return Promise.resolve()
      },
    } as unknown as Nuxt
  }

  it('collects the routes the server builder contributes', async () => {
    expect((await resolveServerRoutes(fakeNuxt([
      { segments: [path('/api/scanned')], route: '/api/scanned', method: 'get', handler: '/scanned.get.ts' },
    ]))).routes).toEqual([
      { segments: [path('/api/scanned')], routes: ['/api/scanned'], handlers: { get: ['/scanned.get.ts'] } },
    ])
  })

  it('resolves to nothing when no builder answers', async () => {
    expect((await resolveServerRoutes(fakeNuxt([]))).routes).toEqual([])
  })

  it('passes on how the builder reads request shapes', async () => {
    const nuxt = {
      callHook: (name: string, _routes: ServerRouteHandler[], context: { requestTypes?: { module: string } }) => {
        if (name === 'server:routes') { context.requestTypes = { module: '@builder/request-types' } }
        return Promise.resolve()
      },
    } as unknown as Nuxt

    expect((await resolveServerRoutes(nuxt)).requestTypes).toEqual({ module: '@builder/request-types' })
  })

  it('fires server:routes:resolved after collection and deduplicates context imports', async () => {
    const nuxt = {
      callHook: (name: string, payload: ServerRouteHandler[] | ServerRouteInfo[], context: { imports?: string[] }) => {
        if (name === 'server:routes') {
          (payload as ServerRouteHandler[]).push({ segments: [path('/api/articles')], route: '/api/articles', method: 'post', handler: '/articles.post.ts' })
        } else if (name === 'server:routes:resolved') {
          const article = (payload as ServerRouteInfo[]).find(r => r.routes.includes('/api/articles'))!
          article.metadata = { post: { invalidates: 'InvalidationList' } as ServerRouteMetadata }
          context.imports?.push('import type { InvalidationList } from \'#cache/types\'', 'import type { InvalidationList } from \'#cache/types\'')
        }
        return Promise.resolve()
      },
    } as unknown as Nuxt

    const resolved = await resolveServerRoutes(nuxt)
    expect(resolved.routes[0]!.metadata).toEqual({ post: { invalidates: 'InvalidationList' } })
    expect(resolved.imports).toEqual(['import type { InvalidationList } from \'#cache/types\''])
  })
})

describe('buildServerRoutes', () => {
  const typesDir = '/project/.nuxt/types'

  function routes (input: Parameters<typeof buildServerRoutes>[0]) {
    return buildServerRoutes(input, typesDir)
  }

  it('passes segments through as the builder reported them', () => {
    expect(routes([
      { segments: [path('/api/a')], routes: [], handlers: { get: ['/project/server/api/a.get.ts'] } },
    ])[0]!.segments).toEqual([path('/api/a')])
  })

  it('describes responses as the serialized return type of the handler', () => {
    expect(routes([
      { segments: [path('/api/a')], routes: [], handlers: { get: ['/project/server/api/a.get.ts'] } },
    ])[0]!.metadata).toEqual({
      GET: { responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/api/a.get").default>>>' },
    })
  })

  it('unions handlers registered for the same route and method', () => {
    const [route] = routes([
      { segments: [path('/api/a')], routes: [], handlers: { get: ['/project/server/one.ts', '/project/server/two.ts'] } },
    ])
    expect(route!.metadata!.GET!.responseType).toBe(
      'Serialize<Awaited<ReturnType<typeof import("../../server/one").default>>> | Serialize<Awaited<ReturnType<typeof import("../../server/two").default>>>',
    )
  })

  it('collapses handlers answering every method into a single entry', () => {
    expect(Object.keys(routes([
      { segments: [path('/api/a')], routes: [], handlers: { [ALL_METHODS]: ['/project/server/a.ts'] } },
    ])[0]!.metadata!)).toEqual(['ALL'])
  })

  it('carries custom metadata fields and keeps default-method response typing when extending a specific method', () => {
    const built = routes([
      {
        segments: [path('/api/articles')],
        routes: ['/api/articles'],
        handlers: { [ALL_METHODS]: ['/project/server/api/articles.ts'] },
        metadata: {
          [ALL_METHODS]: { cacheGroup: '\'public\'' } as ServerRouteMetadata,
          post: { invalidates: 'readonly [\'articles\']' } as ServerRouteMetadata,
        },
      },
    ])

    expect(built[0]!.metadata).toEqual({
      ALL: {
        responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/api/articles").default>>>',
        cacheGroupType: '\'public\'',
      },
      POST: {
        responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/api/articles").default>>>',
        cacheGroupType: '\'public\'',
        invalidatesType: 'readonly [\'articles\']',
      },
    })
  })

  it('applies default metadata only to served methods without emitting ALL or unserved entries', () => {
    const built = routes([
      {
        segments: [path('/api/articles')],
        routes: ['/api/articles'],
        handlers: { get: ['/project/server/api/articles.get.ts'] },
        metadata: {
          [ALL_METHODS]: { cacheGroup: '\'public\'' } as ServerRouteMetadata,
          delete: { invalidates: 'readonly [\'articles\']' } as ServerRouteMetadata,
        },
      },
    ])

    expect(built[0]!.metadata).toEqual({
      GET: {
        responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/api/articles.get").default>>>',
        cacheGroupType: '\'public\'',
      },
    })
  })

  it('ignores built-in endpoint fields when collecting or building custom metadata', () => {
    const injected = {
      response: 'FakeResponse',
      body: 'FakeBody',
      query: 'FakeQuery',
      headers: 'FakeHeaders',
      errorResponse: 'FakeError',
      ambiguousResponse: 'FakeAmbiguous',
      responseHeaders: 'FakeResponseHeaders',
      invalidates: 'readonly [\'articles\']',
    } as unknown as ServerRouteMetadata

    const collected = collectServerRoutes([
      { segments: [path('/api/inline')], method: 'post', handler: '/project/server/api/inline.post.ts', metadata: injected },
    ])
    expect(collected[0]!.metadata).toEqual({ post: { invalidates: 'readonly [\'articles\']' } })

    const built = buildServerRoutes([
      {
        segments: [path('/api/hook')],
        routes: ['/api/hook'],
        handlers: { post: ['/project/server/api/hook.post.ts'] },
        metadata: {
          [ALL_METHODS]: injected,
          post: injected,
        },
      },
    ], typesDir, { module: '@builder/request-types', query: 'QueryOf' })

    expect(built[0]!.metadata).toEqual({
      POST: {
        responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/api/hook.post").default>>>',
        queryType: 'QueryOf<typeof import("../../server/api/hook.post").default>',
        invalidatesType: 'readonly [\'articles\']',
      },
    })
  })

  it('emits one route per pattern, leaving catch-all prefixes to the compiler', () => {
    expect(routes([
      { segments: [path('/api/files'), wildcard], routes: [], handlers: { get: ['/project/server/files.ts'] } },
    ]).map(r => r.segments)).toEqual([[path('/api/files'), wildcard]])
  })

  it('leaves ambiguity between a parameter and its static siblings to the compiler', () => {
    const built = routes([
      { segments: [path('/api/posts'), dynamic], routes: [], handlers: { get: ['/project/server/[id].ts'] } },
      { segments: [path('/api/posts/static')], routes: [], handlers: { get: ['/project/server/static.ts'] } },
    ])
    for (const route of built) {
      expect(Object.keys(route.metadata!.GET!)).toEqual(['responseType'])
    }
  })

  it('describes request shapes with the types the builder declared', () => {
    const requestTypes = { module: '@builder/request-types', body: 'BodyOf', query: 'QueryOf' }
    const [route] = buildServerRoutes([
      { segments: [path('/api/a')], routes: [], handlers: { post: ['/project/server/a.post.ts'] } },
    ], typesDir, requestTypes)

    expect(route!.metadata!.POST).toEqual({
      responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/a.post").default>>>',
      bodyType: 'BodyOf<typeof import("../../server/a.post").default>',
      queryType: 'QueryOf<typeof import("../../server/a.post").default>',
    })
  })

  it('describes responses with the type the builder declared', () => {
    const [route] = buildServerRoutes([
      { segments: [path('/api/a')], routes: [], handlers: { get: ['/project/server/one.ts', '/project/server/two.ts'] } },
    ], typesDir, { module: '@builder/request-types', response: 'ResponseOf' })

    expect(route!.metadata!.GET).toEqual({
      responseType: 'Serialize<ResponseOf<typeof import("../../server/one").default>> | Serialize<ResponseOf<typeof import("../../server/two").default>>',
    })
  })

  it('omits request shapes when the builder declares none', () => {
    const [route] = routes([
      { segments: [path('/api/a')], routes: [], handlers: { post: ['/project/server/a.post.ts'] } },
    ])

    expect(Object.keys(route!.metadata!.POST!)).toEqual(['responseType'])
  })

  it('cannot describe a request served by several handlers at once', () => {
    const [route] = buildServerRoutes([
      { segments: [path('/api/a')], routes: [], handlers: { post: ['/project/server/one.ts', '/project/server/two.ts'] } },
    ], typesDir, { module: '@builder/request-types', body: 'BodyOf' })

    expect(route!.metadata!.POST!.bodyType).toBeUndefined()
  })

  it('keeps explicit module extensions that TypeScript does not try on extensionless imports', () => {
    const built = routes([
      { segments: [path('/api/a')], routes: [], handlers: { get: ['/project/server/api/a.mjs'] } },
      { segments: [path('/api/b')], routes: [], handlers: { get: ['/project/server/api/b.cjs'] } },
      { segments: [path('/api/c')], routes: [], handlers: { get: ['/project/server/api/c.mts'] } },
      { segments: [path('/api/d')], routes: [], handlers: { get: ['/project/server/api/d.cts'] } },
      { segments: [path('/api/e')], routes: [], handlers: { get: ['/project/server/api/e.d.ts'] } },
    ])

    expect(built.map(r => r.metadata!.GET!.responseType)).toEqual([
      'Serialize<Awaited<ReturnType<typeof import("../../server/api/a.mjs").default>>>',
      'Serialize<Awaited<ReturnType<typeof import("../../server/api/b.cjs").default>>>',
      'Serialize<Awaited<ReturnType<typeof import("../../server/api/c.mts").default>>>',
      'Serialize<Awaited<ReturnType<typeof import("../../server/api/d.cts").default>>>',
      'Serialize<Awaited<ReturnType<typeof import("../../server/api/e.js").default>>>',
    ])
  })

  it('prefixes handlers inside the types directory so they stay relative', () => {
    const built = routes([
      { segments: [path('/api/a')], routes: [], handlers: { get: ['/project/.nuxt/types/local.mjs'] } },
      { segments: [path('/api/b')], routes: [], handlers: { get: ['/project/.nuxt/types/.hidden/local.mjs'] } },
    ])

    expect(built.map(r => r.metadata!.GET!.responseType)).toEqual([
      'Serialize<Awaited<ReturnType<typeof import("./local.mjs").default>>>',
      'Serialize<Awaited<ReturnType<typeof import("./.hidden/local.mjs").default>>>',
    ])
  })

  it('resolves extensionless handlers and sibling declarations on disk for both Bundler and nodenext', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-server-routes-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))

    const buildDir = join(dir, '.nuxt')
    const handlersDir = join(dir, 'runtime')
    mkdirSync(buildDir, { recursive: true })
    mkdirSync(join(handlersDir, 'dir-mjs'), { recursive: true })
    mkdirSync(join(handlersDir, 'dir-ts'), { recursive: true })

    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(handlersDir, 'legacy.mjs'), 'export default function () { return { legacy: true } }\n')
    writeFileSync(join(handlersDir, 'legacy.v2.mjs'), 'export default function () { return { v2: true } }\n')
    writeFileSync(join(handlersDir, 'legacy-cjs.cjs'), 'exports.default = function () { return { cjs: true } }\n')
    writeFileSync(join(handlersDir, 'typed-mjs.mjs'), 'export default function () { return { raw: 1 } }\n')
    writeFileSync(join(handlersDir, 'typed-mjs.d.mts'), 'declare const handler: () => { dmts: true }\nexport default handler\n')
    writeFileSync(join(handlersDir, 'typed-cjs.cjs'), 'exports.default = function () { return { raw: 1 } }\n')
    writeFileSync(join(handlersDir, 'typed-cjs.d.cts'), 'declare const handler: () => { dcts: true }\nexport default handler\n')
    writeFileSync(join(handlersDir, 'unbuild-mjs.mjs'), 'export default function () { return { raw: 1 } }\n')
    writeFileSync(join(handlersDir, 'unbuild-mjs.d.ts'), 'declare const handler: () => { dts: true }\nexport default handler\n')
    writeFileSync(join(handlersDir, 'esm.mts'), 'export default function (): { mts: true } { return { mts: true } }\n')
    writeFileSync(join(handlersDir, 'cjs.cts'), 'export default function (): { cts: true } { return { cts: true } }\n')
    writeFileSync(join(handlersDir, 'modern.ts'), 'export default function (): { ts: true } { return { ts: true } }\n')
    writeFileSync(join(handlersDir, 'dir-mjs/index.mjs'), 'export default function () { return { dirMjs: true } }\n')
    writeFileSync(join(handlersDir, 'dir-ts/index.ts'), 'export default function (): { dirTs: true } { return { dirTs: true } }\n')

    const built = buildServerRoutes([
      { segments: [path('/legacy')], routes: [], handlers: { get: [join(handlersDir, 'legacy')] } },
      { segments: [path('/legacy-v2')], routes: [], handlers: { get: [join(handlersDir, 'legacy.v2')] } },
      { segments: [path('/legacy-cjs')], routes: [], handlers: { get: [join(handlersDir, 'legacy-cjs')] } },
      { segments: [path('/typed-mjs')], routes: [], handlers: { get: [join(handlersDir, 'typed-mjs.mjs')] } },
      { segments: [path('/typed-cjs')], routes: [], handlers: { get: [join(handlersDir, 'typed-cjs.cjs')] } },
      { segments: [path('/unbuild-mjs')], routes: [], handlers: { get: [join(handlersDir, 'unbuild-mjs.mjs')] } },
      { segments: [path('/unbuild-noext')], routes: [], handlers: { get: [join(handlersDir, 'unbuild-mjs')] } },
      { segments: [path('/esm')], routes: [], handlers: { get: [join(handlersDir, 'esm')] } },
      { segments: [path('/cjs')], routes: [], handlers: { get: [join(handlersDir, 'cjs')] } },
      { segments: [path('/modern')], routes: [], handlers: { get: [join(handlersDir, 'modern')] } },
      { segments: [path('/dir-mjs')], routes: [], handlers: { get: [join(handlersDir, 'dir-mjs')] } },
      { segments: [path('/dir-ts')], routes: [], handlers: { get: [join(handlersDir, 'dir-ts')] } },
    ], buildDir)

    const specifiers = Object.fromEntries(built.map((route) => {
      const match = route.metadata!.GET!.responseType!.match(/typeof import\("([^"]+)"\)\.default/)
      return [(route.segments[0] as { value: string }).value, match?.[1]]
    }))

    expect(specifiers).toEqual({
      '/legacy': '../runtime/legacy.mjs',
      '/legacy-v2': '../runtime/legacy.v2.mjs',
      '/legacy-cjs': '../runtime/legacy-cjs.cjs',
      '/typed-mjs': '../runtime/typed-mjs.mjs',
      '/typed-cjs': '../runtime/typed-cjs.cjs',
      '/unbuild-mjs': '../runtime/unbuild-mjs.js',
      '/unbuild-noext': '../runtime/unbuild-mjs.js',
      '/esm': '../runtime/esm.mts',
      '/cjs': '../runtime/cjs.cts',
      '/modern': '../runtime/modern',
      '/dir-mjs': '../runtime/dir-mjs/index.mjs',
      '/dir-ts': '../runtime/dir-ts',
    })

    const explicitEntries = Object.entries(specifiers).filter(([route]) => route !== '/modern' && route !== '/dir-ts')
    const dtsPath = join(buildDir, 'server-routes.d.ts')
    writeFileSync(
      dtsPath,
      explicitEntries
        .map(([route, spec], index) => `export type R${index} = Awaited<ReturnType<typeof import(${JSON.stringify(spec)}).default>> // ${route}`)
        .join('\n') + '\n',
    )

    const expectedTypes = [
      '{ legacy: boolean; }',
      '{ v2: boolean; }',
      '{ cjs: boolean; }',
      '{ dmts: true; }',
      '{ dcts: true; }',
      '{ dts: true; }',
      '{ dts: true; }',
      '{ mts: true; }',
      '{ cts: true; }',
      '{ dirMjs: boolean; }',
    ]

    for (const compilerOptions of [
      { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler },
      { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
    ]) {
      const program = ts.createProgram([dtsPath], {
        ...compilerOptions,
        target: ts.ScriptTarget.ESNext,
        allowJs: true,
        allowImportingTsExtensions: true,
        noEmit: true,
        strict: true,
        skipLibCheck: false,
      })
      const sourceFile = program.getSourceFile(dtsPath)!
      expect(program.getSemanticDiagnostics(sourceFile)).toEqual([])

      const checker = program.getTypeChecker()
      const resolvedTypes: string[] = []
      sourceFile.forEachChild((node) => {
        if (ts.isTypeAliasDeclaration(node)) {
          resolvedTypes.push(checker.typeToString(checker.getTypeAtLocation(node)))
        }
      })
      expect(resolvedTypes).toEqual(expectedTypes)
    }
  })
})

describe('collectPageRoutes', () => {
  it('describes a page as a GET route', () => {
    expect(collectPageRoutes([{ path: '/about', file: '/app/pages/about.vue' }])).toEqual([
      { segments: [path('/about')], route: '/about', method: 'get', handler: '/app/pages/about.vue' },
    ])
  })

  it('maps a parameter and a catch-all to the segments the schema is emitted from', () => {
    expect(collectPageRoutes([
      { path: '/users/:id', file: '/a.vue' },
      { path: '/docs/:slug(.*)*', file: '/b.vue' },
    ]).map(r => r.segments)).toEqual([
      [path('/users'), dynamic],
      [path('/docs'), wildcard],
    ])
  })

  it('joins a relative child onto its parent, and leaves an absolute one alone', () => {
    expect(collectPageRoutes([
      {
        path: '/parent',
        file: '/parent.vue',
        children: [
          { path: 'child', file: '/child.vue' },
          { path: '/absolute', file: '/absolute.vue' },
        ],
      },
    ]).map(r => r.route)).toEqual(['/parent', '/parent/child', '/absolute'])
  })

  it('expands an optional parameter into the routes it matches', () => {
    expect(collectPageRoutes([{ path: '/posts/:id?', file: '/a.vue' }]).map(r => r.route))
      .toEqual(['/posts/:id', '/posts'])
  })

  it('describes each alias of a page as a route of its own', () => {
    expect(collectPageRoutes([
      { path: '/about', alias: '/about-us', file: '/about.vue' },
      { path: '/posts/:id?', alias: ['/articles/:id?', '/p/:id'], file: '/post.vue' },
    ]).map(r => r.route)).toEqual([
      '/about',
      '/about-us',
      '/posts/:id',
      '/posts',
      '/articles/:id',
      '/articles',
      '/p/:id',
    ])
  })

  it('joins a relative alias onto its parent, as vue-router does', () => {
    expect(collectPageRoutes([
      {
        path: '/parent',
        file: '/parent.vue',
        children: [
          { path: 'child', alias: 'kid', file: '/child.vue' },
        ],
      },
    ]).map(r => r.route)).toEqual(['/parent', '/parent/child', '/parent/kid'])
  })

  it('skips a page with no file, since there is nothing to answer with', () => {
    expect(collectPageRoutes([{ path: '/no-file' }])).toEqual([])
  })

  it('describes the index page as the root', () => {
    expect(collectPageRoutes([{ path: '/', file: '/index.vue' }])[0]!.segments).toEqual([path('/')])
  })
})

describe('emitServerRoutesModule', () => {
  /** A route set exercising every shape the emitted module has to describe. */
  const routes = buildServerRoutes(collectServerRoutes([
    { route: '/api/hello', method: 'get', segments: [path('/api'), path('/hello')], handler: '/project/server/api/hello.get.ts' },
    { route: '/api/hello', method: 'post', segments: [path('/api'), path('/hello')], handler: '/project/server/api/hello.post.ts' },
    { route: '/api/users/:id', segments: [path('/api'), path('/users'), dynamic], handler: '/project/server/api/users/[id].ts' },
    { route: '/files/**', method: 'get', segments: [path('/files'), wildcard], handler: '/project/server/routes/files/[...path].get.ts' },
  ]), '/project/.nuxt', { module: '@nuxt/nitro-server/request-types', body: 'RequestBodyOf', response: 'ResponseBodyOf' })

  it('emits the module the app layer resolves requests through', () => {
    expect(emitServerRoutesModule({
      routes,
      requestTypes: { module: '@nuxt/nitro-server/request-types', body: 'RequestBodyOf', response: 'ResponseBodyOf' },
      strict: true,
    })).toMatchSnapshot()
  })

  it('names its vocabulary through `#app/types`, which both the app and the server programs resolve', () => {
    const module = emitServerRoutesModule({ routes, strict: false })

    for (const specifier of module.match(/from '[^']+'/g) || []) {
      expect(specifier).not.toMatch(/'fetchdts/)
    }
    expect(module).toContain('from \'#app/types\'')
  })

  it('emits the resolved answer for `strictRouteTypes` rather than a flag to branch on', () => {
    // the enabled answer is in the snapshot, along with the augmentation and the accessors
    expect(emitServerRoutesModule({ routes, strict: false })).toContain('export type StrictFetchPaths = false')
  })

  it('imports an extractor the builder names for several request shapes once', () => {
    const module = emitServerRoutesModule({ routes, requestTypes: { module: '@builder/request-types', body: 'ShapeOf', response: 'ShapeOf' }, strict: true })

    expect(module).toContain('import type { ShapeOf } from \'@builder/request-types\'')
  })

  it('describes pages as routes of their own where they are part of the set', () => {
    const pages = buildServerRoutes(collectServerRoutes(collectPageRoutes([{ path: '/about', file: '/project/app/pages/about.vue' }])), '/project/.nuxt')
      .map(route => ({ ...route, metadata: { GET: { responseType: 'string' } } }))

    expect(emitServerRoutesModule({ routes, pages, strict: true })).toContain('"/about"')
  })

  it('emits custom metadata imports and custom endpoint properties when provided', () => {
    const customRoutes = buildServerRoutes([
      {
        segments: [path('/api/articles')],
        routes: ['/api/articles'],
        handlers: { post: ['/project/server/api/articles.post.ts'] },
        metadata: { post: { invalidates: 'InvalidationList' } as ServerRouteMetadata },
      },
    ], '/project/.nuxt')

    const module = emitServerRoutesModule({
      routes: customRoutes,
      imports: [
        'import type { InvalidationList } from \'#cache/types\'',
        'import type { InvalidationList } from \'#cache/types\'',
      ],
      strict: true,
    })

    expect(module).toContain('"invalidates": InvalidationList')
    expect(module).toContain('export type Meta<Path_, Method extends AnyHTTPMethod | \'\' = \'\'> = TypedFetchResolvedMeta<ServerRoutes, Path_, Method>')
    expect(module.match(/#cache\/types/g)).toHaveLength(1)
  })
})
