import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, normalize } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildNuxt } from '@nuxt/kit'
import { loadNuxt } from '../src/index.ts'

const pagesFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))

describe('typed pages', () => {
  it('generates typed-router.d.ts from a single page scan when preparing', async () => {
    const buildDir = mkdtempSync(join(tmpdir(), 'nuxt-typed-pages-'))
    onTestFinished(() => rmSync(buildDir, { recursive: true, force: true }))

    let pagesExtendCalls = 0
    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: true,
      overrides: {
        _prepare: true,
        buildDir,
        modules: [
          (_options, nuxt) => {
            nuxt.hook('pages:extend', (pages) => {
              pagesExtendCalls++
              pages.push({ name: 'from-module', path: '/from-module', file: join(pagesFixtureDir, 'pages/index.vue') })
            })
          },
        ],
      },
    })
    onTestFinished(() => nuxt.close())

    // `nuxt prepare` and `nuxt build` clear the build dir after modules are set up
    rmSync(buildDir, { recursive: true, force: true })
    await buildNuxt(nuxt)

    const dts = readFileSync(join(buildDir, 'types/typed-router.d.ts'), 'utf8')
    expect(dts).toContain(`'/'`)
    expect(dts).toContain(`'from-module'`)
    expect(pagesExtendCalls).toBe(1)
  })

  it('types the params of the pages like their file names', async () => {
    const dts = await generateTypes({ 'users/[id=int].vue': '', 'docs/[...slug].vue': '', 'blog/[[...slug]].vue': '' })
    expect(routeInfo(dts, '/users/[id=int]')?.params).toBe(`{ 'id': number }`)
    expect(routeInfo(dts, '/docs/[...slug]')?.params).toBe(`{ 'slug': string }`)
    expect(routeInfo(dts, '/blog/[[...slug]]')?.params).toBe(`{ 'slug': string | null }`)
  })

  it('types a path set by definePageMeta like a path set by definePage', async () => {
    const dts = await generateTypes({
      'users/[id=int].vue': `<script setup lang="ts">definePageMeta({ path: '/u/:uid' })</script>`,
      'parent.vue': '',
      'parent/[a].vue': '',
      'parent/[a]/[b].vue': `<script setup lang="ts">definePageMeta({ path: '/abs/:c' })</script>`,
      'parent/[a]/rel.vue': `<script setup lang="ts">definePageMeta({ path: 'rel/:d' })</script>`,
    })
    expect(routeInfo(dts, '/users/[id=int]')).toEqual({ path: '/u/:uid', params: `{ 'uid': string }` })
    expect(routeInfo(dts, '/parent/[a]/[b]')).toEqual({ path: '/abs/:c', params: `{ 'c': string }` })
    expect(routeInfo(dts, '/parent/[a]/rel')).toEqual({ path: '/parent/:a/rel/:d', params: `{ 'a': string, 'd': string }` })
  })

  it('types named views and dotted file names like the pages folder', async () => {
    const dts = await generateTypes({ 'index.vue': '', 'index@aside.vue': '', 'a.b.vue': '' })
    expect(routeInfo(dts, '/a.b')?.path).toBe('/a.b')
    expect(fileInfo(dts, 'app/pages/index@aside.vue')).toContain(`'/'`)
  })

  it('types the legacy route names with `router.options.legacyRouteNames`', async () => {
    const dts = await generateTypes({ 'users/[id=int].vue': '' }, '{ router: { options: { legacyRouteNames: true } } }')
    expect(routeInfo(dts, 'users-id')).toEqual({ path: '/users/:id', params: `{ 'id': number }` })
    expect(routeInfo(dts, '/users/[id=int]')).toBeNull()
  })
})

/** Generates `typed-router.d.ts` for a project with the given pages, relative to `app/pages`. */
async function generateTypes (pages: Record<string, string>, config = '{}') {
  // inside the package so `nuxt` resolves
  const rootDir = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.typed-params-'))
  onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
  for (const [file, script] of Object.entries(pages)) {
    mkdirSync(join(rootDir, 'app/pages', file, '..'), { recursive: true })
    writeFileSync(join(rootDir, 'app/pages', file), `${script}<template><div /></template>`)
  }
  writeFileSync(join(rootDir, 'nuxt.config.ts'), `export default defineNuxtConfig(${config})`)

  const nuxt = await loadNuxt({ cwd: rootDir, ready: true, overrides: { _prepare: true } })
  onTestFinished(() => nuxt.close())
  await buildNuxt(nuxt)
  return readFileSync(join(nuxt.options.buildDir, 'types/typed-router.d.ts'), 'utf8')
}

function routeInfo (dts: string, routeName: string) {
  const name = routeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = dts.match(new RegExp(`'${name}': RouteRecordInfo<\\s*'${name}',\\s*'([^']*)',\\s*(\\{[^}]*\\}|Record<never, never>)`))
  return match && { path: match[1], params: match[2] }
}

function fileInfo (dts: string, file: string) {
  return dts.match(new RegExp(`'${file}': \\{[^}]*\\}`))?.[0]
}
