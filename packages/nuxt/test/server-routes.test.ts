import { describe, expect, it } from 'vitest'
import type { Nuxt, ServerRouteHandler, ServerRouteMetadataEntry, ServerRouteSegment } from 'nuxt/schema'

import { ALL_METHODS, buildServerRoutes, collectPageRoutes, collectServerRoutes, emitServerRoutesModule, resolveServerRouteMetadata, resolveServerRoutes } from '../src/core/utils/server-routes'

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
  function fakeNuxt (contributed: ServerRouteHandler[], metadata: ServerRouteMetadataEntry[] = []) {
    return {
      callHook: (name: string, arg: ServerRouteHandler[] | ServerRouteMetadataEntry[]) => {
        if (name === 'server:routes') { (arg as ServerRouteHandler[]).push(...contributed) }
        if (name === 'server:routes:metadata') { (arg as ServerRouteMetadataEntry[]).push(...metadata) }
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

  it('passes on metadata entries from the metadata hook', async () => {
    const entry: ServerRouteMetadataEntry = { route: '/api/articles', method: 'POST', metadata: { cacheKeysType: 'string[]' } }
    expect((await resolveServerRoutes(fakeNuxt([
      { segments: [path('/api/articles')], route: '/api/articles', method: 'post', handler: '/articles.post.ts' },
    ], [entry]))).metadata).toEqual([entry])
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
})

describe('buildServerRoutes', () => {
  const typesDir = '/project/.nuxt/types'

  function routes (input: Parameters<typeof buildServerRoutes>[0], metadata?: Parameters<typeof buildServerRoutes>[3]) {
    return buildServerRoutes(input, typesDir, undefined, metadata)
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

  it('attaches metadata to the method it names', () => {
    const [route] = routes([
      { segments: [path('/api/a')], routes: ['/api/a'], handlers: { get: ['/project/server/a.get.ts'], post: ['/project/server/a.post.ts'] } },
    ], [{ route: '/api/a', method: 'POST', metadata: { cacheKeysType: 'string[]' } }])

    expect(route!.metadata!.POST).toEqual({
      responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/a").default>>>',
      cacheKeysType: 'string[]',
    })
    expect(route!.metadata!.GET).toEqual({
      responseType: 'Serialize<Awaited<ReturnType<typeof import("../../server/a").default>>>',
    })
  })

  it('attaches metadata to every method when none is named', () => {
    const [route] = routes([
      { segments: [path('/api/a')], routes: ['/api/a'], handlers: { get: ['/project/server/a.get.ts'], post: ['/project/server/a.post.ts'] } },
    ], [{ route: '/api/a', metadata: { cacheKeysType: 'string[]' } }])

    expect(route!.metadata!.GET).toMatchObject({ cacheKeysType: 'string[]' })
    expect(route!.metadata!.POST).toMatchObject({ cacheKeysType: 'string[]' })
  })

  it('attaches metadata to the ALL entry of a handler answering every method', () => {
    const [route] = routes([
      { segments: [path('/api/a')], routes: ['/api/a'], handlers: { [ALL_METHODS]: ['/project/server/a.ts'] } },
    ], [{ route: '/api/a', method: 'DELETE', metadata: { cacheKeysType: 'string[]' } }])

    expect(route!.metadata!.ALL).toMatchObject({ cacheKeysType: 'string[]' })
  })

  it('drops metadata naming no route or an unserved method', () => {
    const [route] = routes([
      { segments: [path('/api/a')], routes: ['/api/a'], handlers: { get: ['/project/server/a.get.ts'] } },
    ], [
      { route: '/api/missing', metadata: { cacheKeysType: 'string[]' } },
      { route: '/api/a', method: 'DELETE', metadata: { cacheKeysType: 'string[]' } },
    ])

    expect(Object.keys(route!.metadata!.GET!)).toEqual(['responseType'])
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
})

describe('resolveServerRouteMetadata', () => {
  const collected = collectServerRoutes([
    { segments: [path('/api/articles')], route: '/api/articles', method: 'get', handler: '/articles.get.ts' },
    { segments: [path('/api/articles')], route: '/api/articles', method: 'post', handler: '/articles.post.ts' },
    { segments: [path('/api/any')], handler: '/any.ts' },
  ])

  it('keeps entries naming a route Nuxt collected', () => {
    const entry: ServerRouteMetadataEntry = { route: '/api/articles', method: 'POST', metadata: { cacheKeysType: 'string[]' } }
    expect(resolveServerRouteMetadata(collected, [entry])).toEqual([entry])
  })

  it('drops entries naming no reported route', () => {
    expect(resolveServerRouteMetadata(collected, [
      { route: '/api/missing', metadata: { cacheKeysType: 'string[]' } },
    ])).toEqual([])
  })

  it('drops entries for a method the route does not serve', () => {
    expect(resolveServerRouteMetadata(collected, [
      { route: '/api/articles', method: 'DELETE', metadata: { cacheKeysType: 'string[]' } },
    ])).toEqual([])
  })

  it('keeps entries for a handler answering every method', () => {
    const entry: ServerRouteMetadataEntry = { route: '/api/any', method: 'DELETE', metadata: { cacheKeysType: 'string[]' } }
    expect(resolveServerRouteMetadata(collected, [entry])).toEqual([entry])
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

  it('emits custom metadata as a field of the endpoint, with its imports', () => {
    const withMetadata = buildServerRoutes(collectServerRoutes([
      { route: '/api/articles', method: 'post', segments: [path('/api'), path('/articles')], handler: '/project/server/api/articles.post.ts' },
    ]), '/project/.nuxt', undefined, [
      { route: '/api/articles', method: 'POST', metadata: { cacheKeysType: 'string[]' }, imports: ['import type { CacheKeys } from \'my-module/types\''] },
    ])

    const module = emitServerRoutesModule({ routes: withMetadata, imports: ['import type { CacheKeys } from \'my-module/types\''], strict: true })

    expect(module).toContain('"cacheKeys": string[]')
    expect(module).toContain('import type { CacheKeys } from \'my-module/types\'')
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
})
