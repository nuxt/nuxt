import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { experimental_createRouter } from 'vue-router/experimental'
import type { NuxtPage } from 'nuxt/schema'
import type { EXPERIMENTAL_ResolverDynamic, EXPERIMENTAL_RouteRecordNormalized_Matchable, EXPERIMENTAL_Router, EXPERIMENTAL_RouterOptions } from 'vue-router/experimental'
import { genRoutes } from '../src/pages/routes.ts'
import { createPagesContext } from '../src/pages/context.ts'
import { augmentPages } from '../src/pages/utils.ts'
import type { RoutesOptions } from '../src/pages/routes.ts'

vi.mock('@nuxt/kit', async (original) => {
  const mod = await original<typeof import('@nuxt/kit')>()
  const nuxt = { options: { rootDir: '/app', experimental: { normalizePageNames: false } } }
  return { ...mod, useNuxt: vi.fn(() => nuxt) }
})

const pages: NuxtPage[] = [
  { name: 'index', path: '/', file: '/app/pages/index.vue' },
  { name: 'about', path: '/about', file: '/app/pages/about.vue', alias: ['/a-propos'], meta: { layout: 'custom' } },
  { name: 'users-id', path: '/users/:id()', file: '/app/pages/users/[id].vue', props: true },
  { name: 'user-id', path: '/user-:id()', file: '/app/pages/user-[id].vue' },
  { name: 'opt', path: '/opt/:x?', file: '/app/pages/opt/[[x]].vue' },
  {
    name: 'parent',
    path: '/parent',
    file: '/app/pages/parent.vue',
    children: [
      { name: 'parent-index', path: '', file: '/app/pages/parent/index.vue' },
      { name: 'parent-child', path: 'child', file: '/app/pages/parent/child.vue' },
    ],
  },
  { name: 'old', path: '/old', file: '/app/pages/old.vue', redirect: '/about' },
  { name: 'files', path: '/files/:path(.*)', file: '/app/pages/files/[...path].vue' },
  { name: 'slug', path: '/:slug(.*)*', file: '/app/pages/[...slug].vue' },
]

const dir = mkdtempSync(join(tmpdir(), 'nuxt-experimental-routes-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

type Resolver = EXPERIMENTAL_RouterOptions['resolver']
type RoutesModule = { records: EXPERIMENTAL_RouteRecordNormalized_Matchable[], createResolver: () => Resolver, prerenderPaths: string[], pagePaths: string[], handleHotUpdate: (router: EXPERIMENTAL_Router) => void }

type MatchOptions = Partial<Pick<RoutesOptions, 'caseSensitive' | 'trailingSlash' | 'resolver' | 'paramParsers'>>

function generate (pages: NuxtPage[], { caseSensitive = false, trailingSlash = 'ignore', resolver, paramParsers }: MatchOptions = {}, onRuntimePath?: (page: NuxtPage, keys: string[]) => void): string {
  return genRoutes(pages, new Set(), {
    caseSensitive,
    trailingSlash,
    resolver,
    paramParsers,
    clientComponentRuntime: '/client',
    serverComponentRuntime: '/server',
    overrideMeta: true,
    onRuntimePath,
  })
}

async function load (pages: NuxtPage[], options?: MatchOptions): Promise<{ code: string, resolver: Resolver } & RoutesModule> {
  const code = generate(pages, options)
  const file = join(dir, `routes-${Math.random().toString(36).slice(2)}.mjs`)
  writeFileSync(file, code)
  const mod = await import(/* @vite-ignore */ pathToFileURL(file).href) as RoutesModule
  return { code, ...mod, resolver: mod.createResolver() }
}

describe('compiled routes', () => {
  it('matches paths like the classic router', async () => {
    const { resolver, records } = await load(pages)
    const resolve = (path: `/${string}`) => {
      const { name, params, matched } = resolver.resolve(path)
      return { name, params, matched: matched.map(record => record.name) }
    }

    expect(resolve('/')).toEqual({ name: 'index', params: {}, matched: ['index'] })
    expect(resolve('/users/42')).toEqual({ name: 'users-id', params: { id: '42' }, matched: ['users-id'] })
    expect(resolve('/users/42/')).toMatchObject({ name: 'users-id' })
    expect(resolve('/users/a%20b')).toMatchObject({ params: { id: 'a b' } })
    expect(resolve('/user-7')).toEqual({ name: 'user-id', params: { id: '7' }, matched: ['user-id'] })
    expect(resolve('/opt')).toEqual({ name: 'opt', params: { x: null }, matched: ['opt'] })
    expect(resolve('/opt/1')).toMatchObject({ name: 'opt', params: { x: '1' } })
    expect(resolve('/parent')).toEqual({ name: 'parent-index', params: {}, matched: ['parent', 'parent-index'] })
    expect(resolve('/parent/child')).toEqual({ name: 'parent-child', params: {}, matched: ['parent', 'parent-child'] })
    expect(resolve('/files/a/b/c')).toMatchObject({ name: 'files', params: { path: 'a/b/c' } })
    expect(resolve('/some/thing')).toEqual({ name: 'slug', params: { slug: ['some', 'thing'] }, matched: ['slug'] })
    expect(resolve('/about/more')).toMatchObject({ name: 'slug' })
    expect(resolve('/ABOUT')).toMatchObject({ name: 'about' })

    // the ranking of vue-router's file-based routes: the alias of `about` is a record of its own
    expect(records.map(record => record.name)).toEqual(['parent-child', 'about', 'about', 'parent-index', 'parent', 'old', 'index', 'users-id', 'opt', 'files', 'user-id', 'slug'])
  })

  it('matches pages emitted from files with the matchers of their files', async () => {
    const ctx = createPagesContext({ roots: ['/app/pages'], trailingSlash: 'ignore' })
    ctx.rebuild(['users/[id=int].vue', 'docs/[...slug].vue', 'blog/[[...slug]].vue', 'moved/[id=int].vue'].map(file => ({ path: `/app/pages/${file}` })))
    const pages = ctx.emit()
    // the path of a module or an alias is compiled from the string, with the param parsers of the file
    pages.find(page => page.name === '/moved/[id=int]')!.path = '/elsewhere/:id'
    pages.find(page => page.name === '/users/[id=int]')!.alias = ['/people/:id']
    const { resolver } = await load(pages)
    const resolve = (path: `/${string}`) => {
      const { name, params } = resolver.resolve(path)
      return { name, params }
    }

    expect(resolve('/users/12')).toEqual({ name: '/users/[id=int]', params: { id: 12 } })
    expect(resolver.resolve('/users/twelve').matched).toEqual([])
    expect(resolve('/docs/a/b')).toEqual({ name: '/docs/[...slug]', params: { slug: 'a/b' } })
    expect(resolver.resolve('/docs').matched).toEqual([])
    expect(resolve('/blog')).toEqual({ name: '/blog/[[...slug]]', params: { slug: null } })
    expect(resolve('/blog/a/b')).toEqual({ name: '/blog/[[...slug]]', params: { slug: 'a/b' } })
    for (const [path, name] of [['/elsewhere', '/moved/[id=int]'], ['/people', '/users/[id=int]']]) {
      expect(resolve(`${path as '/'}/12`)).toEqual({ name, params: { id: 12 } })
      expect(resolver.resolve(`${path as '/'}/twelve`).matched).toEqual([])
    }
  })

  it('keeps the param parsers of pages that a module copies', async () => {
    const ctx = createPagesContext({ roots: ['/app/pages'] })
    ctx.rebuild([{ path: '/app/pages/users/[id=int].vue' }, { path: '/app/pages/search.vue' }, { path: '/app/pages/moved/[id=int].vue' }])
    const pages = ctx.emit()
    await augmentPages(pages, {
      '/app/pages/users/[id=int].vue': '<template><div /></template>',
      '/app/pages/moved/[id=int].vue': `<script setup>definePageMeta({ path: '/elsewhere/:id' })</script>`,
      '/app/pages/search.vue': `<script setup>definePage({ params: { query: { page: 'int' } } })</script>`,
    })
    const localized = pages.flatMap(page => ['', '/fr'].map((prefix): NuxtPage => ({ ...page, name: prefix + page.name, path: prefix + page.path })))
    const { resolver } = await load(localized, { trailingSlash: 'never', caseSensitive: false })

    for (const prefix of ['', '/fr']) {
      expect(resolver.resolve(`${prefix as '/'}/users/12`).params).toEqual({ id: 12 })
      expect(resolver.resolve(`${prefix as '/'}/users/twelve`).matched).toEqual([])
      expect(resolver.resolve(`${prefix as '/'}/search?page=2`).params).toEqual({ page: 2 })
      // the page replaces the path of its file
      expect(resolver.resolve(`${prefix as '/'}/elsewhere/12`).params).toEqual({ id: '12' })
    }
  })

  it('forgets the params of a `definePage()` that was removed from the file', async () => {
    const ctx = createPagesContext({ roots: ['/app/pages'] })
    const file = '/app/pages/search.vue'
    ctx.rebuild([{ path: file }])
    await augmentPages(ctx.emit(), { [file]: `<script setup>definePage({ params: { query: { page: 'int' } } })</script>` })
    const pages = ctx.emit()
    await augmentPages(pages, { [file]: '<template><div /></template>' })

    const { resolver } = await load(pages)
    expect(resolver.resolve('/search?page=2').params).toEqual({})
  })

  it('matches query and hash params from a custom route block', async () => {
    const ctx = createPagesContext({ roots: ['/app/pages'], trailingSlash: 'ignore' })
    ctx.rebuild([{ path: '/app/pages/search.vue' }])
    const pages = ctx.emit()
    await augmentPages(pages, {
      '/app/pages/search.vue': `<script setup>definePage({ params: { query: { page: 'int' }, hash: { section: 'int' } } })</script>`,
    })
    const { resolver, code } = await load(pages)

    expect(code).toContain('MatcherPatternQueryParam')
    expect(code).toContain('MatcherPatternHashParam')
    expect(resolver.resolve('/search?page=2#3')).toMatchObject({
      params: { page: 2, section: 3 },
    })
  })

  it('matches params with the custom param parsers', async () => {
    const parserFile = join(dir, 'lower.mjs')
    writeFileSync(parserFile, [
      `import { defineParamParser, miss } from 'vue-router/experimental'`,
      `export const parser = defineParamParser({ get: value => value === value.toLowerCase() ? value.toUpperCase() : miss(), set: value => value.toLowerCase() })`,
    ].join('\n'))
    const ctx = createPagesContext({ roots: ['/app/pages'], trailingSlash: 'ignore' })
    ctx.rebuild([{ path: '/app/pages/tags/[tag=lower].vue' }])
    const { resolver } = await load(ctx.emit(), { paramParsers: new Map([['lower', { filePath: parserFile }]]) })

    expect(resolver.resolve('/tags/vue')).toMatchObject({ name: '/tags/[tag=lower]', params: { tag: 'VUE' } })
    expect(resolver.resolve('/tags/Vue').matched).toEqual([])
    expect(resolver.resolve({ name: '/tags/[tag=lower]', params: { tag: 'NUXT' } }).path).toBe('/tags/nuxt')
  })

  it('compiles the path string of a page scanned with other matching options', async () => {
    const ctx = createPagesContext({ roots: ['/app/pages'], caseSensitive: true })
    ctx.rebuild([{ path: '/app/pages/users/[id=int].vue' }])
    const { resolver } = await load(ctx.emit(), { caseSensitive: false })
    expect(resolver.resolve('/USERS/12')).toMatchObject({ name: '/users/[id=int]', params: { id: 12 } })
  })

  it('prerenders the root path of a root catch-all page', async () => {
    const ctx = createPagesContext({ roots: ['/app/pages'] })
    ctx.rebuild([{ path: '/app/pages/[...slug].vue' }, { path: '/app/pages/docs/[...path].vue' }])
    const { resolver, prerenderPaths } = await load(ctx.emit())
    expect(resolver.resolve('/')).toMatchObject({ name: '/[...slug]', params: { slug: '' } })
    expect(prerenderPaths).toEqual(['/'])
  })

  it('keeps every index child when several parents have one', async () => {
    const { resolver } = await load([
      { name: 'a-layout', path: '/a', file: '/app/pages/a.vue', children: [{ name: 'a', path: '', file: '/app/pages/a/index.vue' }] },
      { name: 'b-layout', path: '/b', file: '/app/pages/b.vue', children: [{ name: 'b', path: '', file: '/app/pages/b/index.vue' }, { name: 'b-c', path: 'c', file: '/app/pages/b/c.vue' }] },
    ])
    expect(resolver.resolve('/a').matched.map(record => record.name)).toEqual(['a-layout', 'a'])
    expect(resolver.resolve('/b').matched.map(record => record.name)).toEqual(['b-layout', 'b'])
    expect(resolver.resolve('/b/c').matched.map(record => record.name)).toEqual(['b-layout', 'b-c'])
  })

  it('resolves aliases to the original record', async () => {
    const { resolver } = await load(pages)
    const alias = resolver.resolve('/a-propos')
    expect(alias.name).toBe('about')
    expect(alias.matched[0]!.aliasOf).toBe(resolver.getRoute('about'))
    expect(alias.matched[0]!.meta).toEqual({ layout: 'custom' })
    expect(resolver.resolve({ name: 'about', params: {} }).path).toBe('/about')
  })

  it('builds paths like the classic router', async () => {
    const { resolver } = await load(pages)
    const build = (name: string, params: Record<string, unknown> = {}) => resolver.resolve({ name, params }).fullPath
    expect(build('index')).toBe('/')
    expect(build('users-id', { id: 'a b/c' })).toBe('/users/a%20b%2Fc')
    expect(build('user-id', { id: '7' })).toBe('/user-7')
    expect(build('opt')).toBe('/opt')
    expect(build('opt', { x: '1' })).toBe('/opt/1')
    expect(build('parent-index')).toBe('/parent')
    expect(build('parent-child')).toBe('/parent/child')
    expect(build('files', { path: 'a/b c' })).toBe('/files/a/b%20c')
    expect(build('slug', { slug: ['a', 'b c'] })).toBe('/a/b%20c')
    expect(build('slug', { slug: [] })).toBe('/')
  })

  it('picks the most specific page when several can match', async () => {
    const { resolver } = await load([
      { name: 'users', path: '/users', file: '/app/pages/users/index.vue' },
      { name: 'users-new', path: '/users/new', file: '/app/pages/users/new.vue' },
      { name: 'users-id', path: '/users/:id()', file: '/app/pages/users/[id].vue' },
      { name: 'users-id-edit', path: '/users/:id()/edit', file: '/app/pages/users/[id]/edit.vue' },
      { name: 'blog-year', path: '/blog/:year(\\d+)', file: '/app/pages/blog/[year].vue' },
      { name: 'blog-slug', path: '/blog/:slug+', file: '/app/pages/blog/[...slug].vue' },
      { name: 'docs-intro', path: '/docs/intro', file: '/app/pages/docs/intro.vue' },
      { name: 'docs-path', path: '/docs/:path(.*)*', file: '/app/pages/docs/[...path].vue' },
      { name: 'lang-about', path: '/:lang?/about', file: '/app/pages/[[lang]]/about.vue' },
      { name: 'v-id-slug', path: '/v/:id()-:slug()', file: '/app/pages/v/[id]-[slug].vue' },
      { name: 'v-id', path: '/v/:id()', file: '/app/pages/v/[id].vue' },
      { name: 'page', path: '/:page()', file: '/app/pages/[page].vue' },
      { name: 'slug', path: '/:slug(.*)*', file: '/app/pages/[...slug].vue' },
    ], { trailingSlash: 'never' })
    const resolve = (path: `/${string}`) => {
      const { name, params } = resolver.resolve(path)
      return { name, params }
    }

    expect(resolve('/users')).toEqual({ name: 'users', params: {} })
    expect(resolve('/users/new')).toEqual({ name: 'users-new', params: {} })
    expect(resolve('/users/42')).toEqual({ name: 'users-id', params: { id: '42' } })
    expect(resolve('/users/42/edit')).toEqual({ name: 'users-id-edit', params: { id: '42' } })
    expect(resolve('/blog/2024')).toEqual({ name: 'blog-year', params: { year: '2024' } })
    expect(resolve('/blog/hello')).toEqual({ name: 'blog-slug', params: { slug: ['hello'] } })
    expect(resolve('/blog/2024/hello')).toEqual({ name: 'blog-slug', params: { slug: ['2024', 'hello'] } })
    expect(resolve('/docs/intro')).toEqual({ name: 'docs-intro', params: {} })
    expect(resolve('/docs/a/b')).toEqual({ name: 'docs-path', params: { path: ['a', 'b'] } })
    // as in the classic router, a single dynamic segment wins over an optional one before a static one
    expect(resolve('/about')).toEqual({ name: 'page', params: { page: 'about' } })
    expect(resolve('/fr/about')).toEqual({ name: 'lang-about', params: { lang: 'fr' } })
    expect(resolve('/v/1-intro')).toEqual({ name: 'v-id-slug', params: { id: '1', slug: 'intro' } })
    expect(resolve('/v/1')).toEqual({ name: 'v-id', params: { id: '1' } })
    expect(resolve('/contact')).toEqual({ name: 'page', params: { page: 'contact' } })
    expect(resolve('/a/b/c')).toEqual({ name: 'slug', params: { slug: ['a', 'b', 'c'] } })
  })

  it('matches pages with non-ASCII paths', async () => {
    const { resolver } = await load([
      { name: 'ete', path: '/été', file: '/app/pages/été.vue' },
      { name: 'cafe-id', path: '/café/:id()', file: '/app/pages/café/[id].vue' },
    ])
    expect(resolver.resolve('/%C3%A9t%C3%A9').name).toBe('ete')
    expect(resolver.resolve('/caf%C3%A9/1')).toMatchObject({ name: 'cafe-id', params: { id: '1' } })
    expect(resolver.resolve({ name: 'ete', params: {} }).path).toBe('/%C3%A9t%C3%A9')
  })

  it('shares path matchers between a parent and its index child', async () => {
    const { resolver } = await load(pages)
    const [parent, index] = resolver.resolve('/parent').matched
    expect(parent!.path).toBe(index!.path)
    expect(resolver.getRoute('about')!.path).not.toBe(resolver.getRoute('index')!.path)
  })

  it('respects case sensitivity', async () => {
    const { resolver } = await load(pages, { caseSensitive: true })
    expect(resolver.resolve('/ABOUT').name).toBe('slug')
    expect(resolver.resolve('/USERS/1').name).toBe('slug')
    expect(resolver.resolve('/users/1').name).toBe('users-id')
  })

  it('ignores a trailing slash by default', async () => {
    const { resolver } = await load(pages)
    expect(resolver.resolve('/about/').name).toBe('about')
    expect(resolver.resolve('/opt/').name).toBe('opt')
    expect(resolver.resolve('/opt/1/').params).toEqual({ x: '1' })
    expect(resolver.resolve({ name: 'about', params: {} }).path).toBe('/about')
  })

  it('rejects a trailing slash with trailingSlash: never', async () => {
    const { resolver } = await load(pages, { trailingSlash: 'never' })
    const name = (path: `/${string}`) => resolver.resolve(path).name
    expect(name('/')).toBe('index')
    expect(name('/about')).toBe('about')
    expect(name('/ABOUT')).toBe('about')
    expect(name('/about/')).toBe('slug')
    expect(name('/users/42')).toBe('users-id')
    expect(name('/users/42/')).toBe('slug')
    expect(name('/opt')).toBe('opt')
    expect(name('/opt/')).toBe('slug')
    expect(name('/parent')).toBe('parent-index')
    expect(name('/parent/')).toBe('slug')
    // catch-all routes ignore the option
    expect(resolver.resolve('/files/a/').params).toEqual({ path: 'a/' })
    expect(resolver.resolve({ name: 'opt', params: { x: '1' } }).path).toBe('/opt/1')
  })

  it('requires a trailing slash with trailingSlash: always', async () => {
    const { resolver, prerenderPaths } = await load(pages, { trailingSlash: 'always' })
    const name = (path: `/${string}`) => resolver.resolve(path).name
    const build = (name: string, params: Record<string, unknown> = {}) => resolver.resolve({ name, params }).path
    expect(name('/')).toBe('index')
    expect(name('/about/')).toBe('about')
    expect(name('/about')).toBe('slug')
    expect(name('/users/42/')).toBe('users-id')
    expect(name('/users/42')).toBe('slug')
    expect(name('/opt/')).toBe('opt')
    expect(name('/opt/1/')).toBe('opt')
    expect(name('/opt/1')).toBe('slug')
    expect(name('/parent/child/')).toBe('parent-child')
    expect(name('/parent/child')).toBe('slug')
    expect(build('index')).toBe('/')
    expect(build('about')).toBe('/about/')
    expect(build('users-id', { id: '42' })).toBe('/users/42/')
    expect(build('opt')).toBe('/opt/')
    expect(build('parent-index')).toBe('/parent/')
    expect(build('files', { path: 'a/b' })).toBe('/files/a/b')
    expect(build('slug', { slug: ['a'] })).toBe('/a')
    expect(prerenderPaths).toEqual(['/', '/about/', '/parent/', '/parent/child/', '/old/'])
  })

  it('lists static paths to prerender and keeps components lazy', async () => {
    const { prerenderPaths, code, records } = await load(pages)
    expect(prerenderPaths).toEqual(['/', '/about', '/parent', '/parent/child', '/old'])
    expect(code).toContain('import("/app/pages/users/[id].vue")')
    expect(typeof records.find(record => record.name === 'users-id')!.components!.default).toBe('function')
    expect(records.find(record => record.name === 'users-id')!.props).toEqual({ default: true })
    expect(records.find(record => record.name === 'old')!.redirect).toBe('/about')
  })

  it('lists the path patterns of the pages without catch-all routes', async () => {
    const { pagePaths } = await load(pages)
    expect(pagePaths).toEqual(['/parent/child', '/about', '/a-propos', '/parent', '/old', '/', '/users/:id()', '/opt/:x?', '/user-:id()'])
  })

  it('shares one fixed resolver by default', async () => {
    const { createResolver } = await load(pages)
    expect(createResolver()).toBe(createResolver())
    expect('addRoute' in createResolver()).toBe(false)
  })

  it('creates a dynamic resolver for each app with resolver: dynamic', async () => {
    const { createResolver } = await load(pages, { resolver: 'dynamic', caseSensitive: true, trailingSlash: 'never' })
    const first = createResolver() as unknown as EXPERIMENTAL_ResolverDynamic
    const second = createResolver() as unknown as EXPERIMENTAL_ResolverDynamic
    expect(first.resolve('/users/42')).toMatchObject({ name: 'users-id', params: { id: '42' } })

    first.addRoute({ name: 'runtime', path: '/runtime/:id', components: { default: {} } })
    expect(first.resolve('/runtime/1')).toMatchObject({ name: 'runtime', params: { id: '1' } })
    // the options of the app apply to the routes added at runtime
    expect(first.resolve('/Runtime/1').name).toBe('slug')
    expect(first.resolve('/runtime/1/').name).toBe('slug')
    // the page routes keep their rank
    expect(first.resolve('/about').name).toBe('about')
    // routes added to one app do not leak into another
    expect(second.resolve('/runtime/1').name).toBe('slug')

    first.removeRoute('about')
    expect(first.resolve('/about').name).toBe('slug')
    expect(second.resolve('/about').name).toBe('about')
  })

  it.each(['fixed', 'dynamic'] as const)('resolves every page without a name with resolver: %s', async (type) => {
    const file = '/app/pages/about.vue'
    const { resolver } = await load([
      // the index child of a parent page owns its name
      ...['a', 'b'].map((name): NuxtPage => ({ path: `/${name}`, file, children: [{ name, path: '', file }, { name: `${name}-child`, path: 'child', file }] })),
      { path: '/x/:id', file },
      { path: '/y', file },
      { path: '/old', redirect: '/y' },
      { path: '/group', children: [{ name: 'in-group', path: 'in', file }] },
    ], { resolver: type })
    const matched = (path: string) => resolver.resolve(path as '/').matched.length

    expect(['/a', '/a/child', '/b', '/b/child', '/x/1', '/y', '/old', '/group/in'].map(matched)).toEqual([2, 2, 2, 2, 1, 1, 1, 2])
    expect(matched('/group')).toBe(0)
    expect(resolver.resolve('/a').name).toBe('a')

    // like `router.push({ query })` on the page
    const current = resolver.resolve('/x/1')
    expect(resolver.resolve({ query: { page: '2' } }, current as any).fullPath).toBe('/x/1?page=2')
  })

  it('does not match a page that is only a parent', async () => {
    const files = {
      '/app/pages/users/_parent.vue': '<template><div /></template>',
      '/app/pages/users/[id].vue': '<template><div /></template>',
      '/app/pages/hidden.vue': '<script setup>definePage({ name: false })</script>',
      '/app/pages/hidden/child.vue': '<template><div /></template>',
    }
    const ctx = createPagesContext({ roots: ['/app/pages'] })
    ctx.rebuild(Object.keys(files).map(path => ({ path })))
    const pages = ctx.emit()
    await augmentPages(pages, files)
    const { resolver, prerenderPaths } = await load(pages)

    expect(resolver.resolve('/users').matched).toEqual([])
    expect(resolver.resolve('/users/1').matched).toHaveLength(2)
    expect(resolver.resolve('/hidden').matched).toEqual([])
    expect(resolver.resolve('/hidden/child').matched).toHaveLength(2)
    expect(prerenderPaths).toEqual(['/hidden/child'])
  })

  it('passes `props` to the default view of a page with named views', async () => {
    const file = '/app/pages/about.vue'
    const { records } = await load([
      { name: 'a', path: '/a', file, components: { default: file, aside: file }, props: true },
      { name: 'b', path: '/b', file, components: { default: file, aside: file }, props: { default: true, aside: false } as any },
    ])
    expect(records.map(record => record.props)).toEqual([{ default: true }, { default: true, aside: false }])
  })

  describe('hot updates', () => {
    type Accept = (mod: RoutesModule) => void
    async function setup (before: NuxtPage[], path: string, options?: MatchOptions) {
      const hot = { data: {} as Record<string, unknown>, accept: (cb: Accept) => { accept = cb }, invalidate: vi.fn() }
      let accept: Accept
      vi.stubGlobal('__TEST_HOT__', hot)
      onTestFinished(() => { vi.unstubAllGlobals() })
      const { resolver, handleHotUpdate } = await load(before, options)
      const router = experimental_createRouter({ history: createMemoryHistory(), resolver })
      handleHotUpdate(router)
      router.beforeResolve((to) => {
        // the page files do not exist
        for (const record of to.matched) { record.components = { default: {} } }
      })
      for (const record of (resolver as EXPERIMENTAL_ResolverDynamic).getRoutes()) { record.components = { default: {} } }
      await router.push(path)
      const navigations = vi.fn()
      router.afterEach(navigations)
      return {
        router,
        navigations,
        async update (after: NuxtPage[]) {
          // the new module registers its own callback, Vite calls the previous one
          const acceptUpdate = accept
          const mod = await load(after, options)
          for (const record of mod.records) { record.components = { default: {} } }
          acceptUpdate(mod)
          expect(hot.invalidate).not.toHaveBeenCalled()
          await new Promise(resolve => setTimeout(resolve))
        },
      }
    }
    const page = (name: string, meta?: NuxtPage['meta'], path = '/users/:id()'): NuxtPage => ({ name, path, file: '/app/pages/users/[id].vue', meta })

    it('updates the name and the params of the current route', async () => {
      const { router, update } = await setup([page('user')], '/users/1?q=a#b')
      await update([page('member', undefined, '/users/:userId()')])
      expect(router.currentRoute.value).toMatchObject({ name: 'member', params: { userId: '1' }, fullPath: '/users/1?q=a#b' })
    })

    it('does not navigate when only `meta` changes', async () => {
      const { router, navigations, update } = await setup([page('user', { a: 1 })], '/users/1')
      await update([page('user', { b: 2 })])
      expect(router.currentRoute.value.meta).toEqual({ b: 2 })
      expect(navigations).not.toHaveBeenCalled()
    })

    it('keeps the routes added at runtime with resolver: dynamic', async () => {
      const { router, update } = await setup([page('user')], '/users/1', { resolver: 'dynamic' })
      const resolver = () => router.options.resolver as EXPERIMENTAL_ResolverDynamic
      resolver().addRoute({ name: 'runtime', path: '/runtime', components: { default: {} } })
      await update([page('member')])
      expect(router.resolve('/runtime').name).toBe('runtime')
      expect(router.resolve('/users/1').name).toBe('member')
      // routes added after the update are for the active resolver
      resolver().addRoute({ name: 'later', path: '/later', components: { default: {} } })
      expect(router.resolve('/later').name).toBe('later')
    })
  })

  it('reports page paths that are only known at runtime', async () => {
    const { dynamicPageMetaCache } = await import('../src/pages/page-meta-extraction.ts')
    const { useNuxt } = await import('@nuxt/kit')
    dynamicPageMetaCache(useNuxt()).set('/app/pages/dynamic.vue', new Set(['path']))
    const reported: [string | undefined, string[]][] = []
    const code = generate([{ name: 'dynamic', path: '/dynamic', file: '/app/pages/dynamic.vue' }], {}, (page, keys) => reported.push([page.file, keys]))
    expect(reported).toEqual([['/app/pages/dynamic.vue', ['path']]])
    // the path scanned from the file is compiled instead of the runtime value
    expect(code).toContain(`new MatcherPatternPathStatic('/dynamic', true, null)`)
  })

  it('resolves a relative alias of a root page against the root', async () => {
    const { resolver, pagePaths } = await load([{ name: 'index', path: '/', file: '/app/pages/index.vue', alias: ['people'] }])
    expect(resolver.resolve('/people').name).toBe('index')
    expect(pagePaths).toEqual(['/people', '/'])
  })
})
