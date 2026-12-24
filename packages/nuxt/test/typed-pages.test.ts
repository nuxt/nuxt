import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, normalize } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildNuxt, runWithNuxtContext, writeTypes } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { loadNuxt } from '../src/index.ts'
import pkg from '../package.json' with { type: 'json' }

const pagesFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))
const range = pkg.peerDependencies['vue-router']

/** Packages a test project does not have installed, so Nuxt is not asked to install them. */
const missingPackages = vi.hoisted(() => new Set<string>())
const ensureDependencyInstalled = vi.hoisted(() => vi.fn((names: string | string[]) => {
  const missing = [names].flat().filter(name => missingPackages.has(name))
  return Promise.resolve(Array.isArray(names) ? (missing.length ? missing : true) : missing.length === 0)
}))
vi.mock('@nuxt/kit', async (original) => {
  const mod = await original<typeof import('@nuxt/kit')>()
  return { ...mod, ensureDependencyInstalled }
})

/**
 * The test project `vue-router` resolves from, when set. This workspace installs `vue-router`,
 * and Nuxt resolves it from its own directory, so a test project would always have it.
 */
const routerResolution = vi.hoisted(() => ({ projectDir: '' }))
vi.mock('exsolve', async (original) => {
  const mod = await original<typeof import('exsolve')>()
  return {
    ...mod,
    resolveModulePath: (id: string, options: Parameters<typeof mod.resolveModulePath>[1] = {}) => {
      if (!routerResolution.projectDir || !/^vue-router(?:$|\/)/.test(id)) {
        return mod.resolveModulePath(id, options)
      }
      return mod.resolveModulePath(id, { ...options, from: [`${routerResolution.projectDir}/`] })
    },
  }
})

beforeEach(() => {
  missingPackages.clear()
  ensureDependencyInstalled.mockClear()
  routerResolution.projectDir = ''
})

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

  it('skips generating typed-router.d.ts during production builds without typeCheck while keeping type references', async () => {
    const buildDir = mkdtempSync(join(tmpdir(), 'nuxt-typed-pages-prod-'))
    onTestFinished(() => rmSync(buildDir, { recursive: true, force: true }))

    const nuxt = await loadNuxt({
      cwd: pagesFixtureDir,
      ready: true,
      overrides: {
        dev: false,
        _prepare: false,
        buildDir,
        typesDir: buildDir,
        typescript: { typeCheck: false },
      },
    })
    onTestFinished(() => nuxt.close())

    rmSync(buildDir, { recursive: true, force: true })
    await runWithNuxtContext(nuxt, () => nuxt.callHook('app:templatesGenerated', {} as any, [], undefined))
    await writeTypes(nuxt)

    expect(existsSync(join(buildDir, 'types/typed-router.d.ts'))).toBe(false)
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).toContain('types/typed-router.d.ts')
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).toContain('types="vue-router"')

    const { setupTypedRouter } = await import('../src/pages/typed-router.ts')
    const resolvePages = vi.fn(() => Promise.resolve([]))
    await setupTypedRouter(nuxt, { resolvePages, getParamParsers: () => new Map() })
    await runWithNuxtContext(nuxt, () => nuxt.callHook('app:templatesGenerated', {} as any, [], undefined))
    expect(resolvePages).not.toHaveBeenCalled()
  })

  it('types the params of the pages like their file names', async () => {
    const dts = await generateTypes({ 'users/[id=int].vue': '', 'docs/[...slug].vue': '', 'blog/[[...slug]].vue': '' })
    expect(routeInfo(dts, '/users/[id=int]')?.params).toBe(`{ 'id': number }`)
    expect(routeInfo(dts, '/docs/[...slug]')?.params).toBe(`{ 'slug': string }`)
    expect(routeInfo(dts, '/blog/[[...slug]]')?.params).toBe(`{ 'slug'?: string | null }`)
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

  it('types the parsed params of a page with another path', async () => {
    const dts = await generateTypes(
      {
        'users/[id=int].vue': '',
        'moved/[id=int].vue': `<script setup lang="ts">definePageMeta({ path: '/elsewhere/:id' })</script>`,
      },
      `{ hooks: { 'pages:resolved': (pages) => { pages.push(...pages.map(page => ({ ...page, name: '/fr' + page.name, path: '/fr' + page.path }))) } } }`,
    )
    for (const prefix of ['', '/fr']) {
      expect(routeInfo(dts, `${prefix}/users/[id=int]`)).toEqual({ path: `${prefix}/users/:id`, params: `{ 'id': number }` })
      // the page replaces the path of its file
      expect(routeInfo(dts, `${prefix}/moved/[id=int]`)).toEqual({ path: `${prefix}/elsewhere/:id`, params: `{ 'id': string }` })
    }
  })

  it('types the params of the custom param parsers in `app/params`', async () => {
    const dts = await generateTypes({
      'tags/[tag=len].vue': '',
      '../params/len.ts': `import { defineParamParser } from 'vue-router/experimental'\nexport const parser = defineParamParser({ get: (value: string) => value.length, set: (value: number) => 'x'.repeat(value) })`,
    })
    expect(routeInfo(dts, '/tags/[tag=len]')?.params).toBe(`{ 'tag': Exclude<Param_len, unknown[] | null> }`)
    expect(dts).toContain(`type Param_len = _ExtractParamParserType<typeof import('../../app/params/len.ts').parser>`)
  })

  it('types path and query params declared with `definePage()`', async () => {
    const dts = await generateTypes({
      'users/[id].vue': `<script setup lang="ts">definePage({ props: true, params: { path: { id: 'len' }, query: { q: { parser: 'len' } } } })</script>`,
      '../params/len.ts': `import { defineParamParser } from 'vue-router/experimental'\nexport const parser = defineParamParser({ get: (value: string) => value.length, set: (value: number) => 'x'.repeat(value) })`,
    })
    const info = routeInfo(dts, '/users/[id]')
    expect(info?.params).toContain(`'id': Exclude<Param_len, unknown[] | null>`)
    expect(info?.params).toContain(`'q'`)
    expect(dts).toContain('Param_len')
  })

  it('types the params of a parser from a layer with a custom `dir.params`', async () => {
    const dts = await generateTypes(
      { 'tags/[tag=len].vue': '' },
      `{ extends: ['./layers/base'] }`,
      {
        'nuxt.config.ts': `export default defineNuxtConfig({ dir: { params: 'parsers' } })`,
        'app/parsers/len.ts': `import { defineParamParser } from 'vue-router/experimental'\nexport const parser = defineParamParser({ get: (value: string) => value.length, set: (value: number) => 'x'.repeat(value) })`,
      },
    )
    expect(routeInfo(dts, '/tags/[tag=len]')?.params).toBe(`{ 'tag': Exclude<Param_len, unknown[] | null> }`)
    expect(dts).toContain(`app/parsers/len.ts`)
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

/** Generates `typed-router.d.ts` for a project with the given files, relative to `app/pages`. */
async function generateTypes (pages: Record<string, string>, config = '{}', layerFiles?: Record<string, string>) {
  // inside the package so `nuxt` resolves
  const rootDir = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.typed-params-'))
  onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
  for (const [file, script] of Object.entries(pages)) {
    mkdirSync(join(rootDir, 'app/pages', file, '..'), { recursive: true })
    writeFileSync(join(rootDir, 'app/pages', file), file.endsWith('.vue') ? `${script}<template><div /></template>` : script)
  }
  for (const [file, contents] of Object.entries(layerFiles ?? {})) {
    mkdirSync(join(rootDir, 'layers/base', file, '..'), { recursive: true })
    writeFileSync(join(rootDir, 'layers/base', file), contents)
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

describe('pages without a usable vue-router', () => {
  /** A project with a page, and a `vue-router` of `version` installed when one is given. */
  function createProject (version?: string) {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-typed-pages-router-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    routerResolution.projectDir = rootDir
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'app', private: true }))
    mkdirSync(join(rootDir, 'pages'), { recursive: true })
    writeFileSync(join(rootDir, 'pages/index.vue'), '<template><div /></template>\n')
    if (version) {
      const dir = join(rootDir, 'node_modules/vue-router')
      mkdirSync(dir, { recursive: true })
      // the exports of an installed `vue-router@4`, without the `./unplugin` subpath
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'vue-router',
        version,
        type: 'module',
        exports: { '.': './index.mjs', './package.json': './package.json' },
      }))
      writeFileSync(join(dir, 'index.mjs'), 'export {}\n')
    }
    return rootDir
  }

  async function prepare (rootDir: string) {
    const buildDir = join(rootDir, '.nuxt')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: { _prepare: true, buildDir },
    })
    onTestFinished(() => nuxt.close())

    rmSync(buildDir, { recursive: true, force: true })
    // templates are generated by the build, which needs `nuxt` installed in the project
    await runWithNuxtContext(nuxt, () => nuxt.callHook('app:templatesGenerated', {} as any, [], undefined))
    await writeTypes(nuxt)
    return { nuxt, buildDir }
  }

  it('prepares without typed routes when the project has no vue-router', async () => {
    missingPackages.add('vue-router')

    const { buildDir } = await prepare(createProject())

    expect(ensureDependencyInstalled).toHaveBeenCalledWith('vue-router', expect.objectContaining({ dev: false }))
    expect(existsSync(join(buildDir, 'types/typed-router.d.ts'))).toBe(false)
    // a reference to a package that is not installed fails the user's typecheck
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).not.toContain('types="vue-router')
    expect(readFileSync(join(buildDir, 'tsconfig.json'), 'utf8')).not.toContain('vue-router/volar')
  })

  it('prepares without typed routes when the project installs vue-router v4', async () => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1023')
    onTestFinished(() => report.mockRestore())

    const { buildDir } = await prepare(createProject('4.6.4'))

    expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: 'vue-router', version: '4.6.4' }))
    expect(existsSync(join(buildDir, 'types/typed-router.d.ts'))).toBe(false)
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).not.toContain('types="vue-router')
  })

  it.each([undefined, '4.6.4'])('fails with the install command outside of prepare (vue-router: %s)', async (version) => {
    if (!version) { missingPackages.add('vue-router') }

    await withDiagnosticsAsync(() => expect(loadNuxt({ cwd: createProject(version), ready: true })).rejects.toMatchObject({
      name: 'NUXT_B1038',
      message: version
        ? `Pages need \`vue-router@${range}\`, but the project has \`vue-router@${version}\` installed.`
        : `Pages need \`vue-router@${range}\`, which the project does not have installed.`,
      fix: `Run \`npm i "vue-router@${range}"\` to install it.`,
    }), version ? ['NUXT_B1023', 'NUXT_B1038'] : 'NUXT_B1038')
  })
})
