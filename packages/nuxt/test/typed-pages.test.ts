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
const routerResolution = vi.hoisted(() => ({ projectDir: '', hidden: new Set<string>() }))
vi.mock('exsolve', async (original) => {
  const mod = await original<typeof import('exsolve')>()
  return {
    ...mod,
    resolveModulePath: (id: string, options: Parameters<typeof mod.resolveModulePath>[1] = {}) => {
      if (routerResolution.hidden.has(id)) { return undefined }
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
  routerResolution.hidden.clear()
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
        experimental: { typedPages: true },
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
        experimental: { typedPages: true },
      },
    })
    onTestFinished(() => nuxt.close())

    rmSync(buildDir, { recursive: true, force: true })
    await runWithNuxtContext(nuxt, () => nuxt.callHook('app:templatesGenerated', {} as any, [], undefined))
    await writeTypes(nuxt)

    expect(existsSync(join(buildDir, 'types/typed-router.d.ts'))).toBe(false)
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).toContain('types/typed-router.d.ts')
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).toContain('types="vue-router/auto-routes"')

    const probeRoot = mkdtempSync(join(tmpdir(), 'nuxt-router-import-probe-'))
    onTestFinished(() => rmSync(probeRoot, { recursive: true, force: true }))
    const routerDir = join(probeRoot, 'node_modules/vue-router')
    mkdirSync(routerDir, { recursive: true })
    writeFileSync(join(routerDir, 'package.json'), JSON.stringify({
      name: 'vue-router',
      type: 'module',
      exports: { './unplugin': './unplugin.mjs' },
    }))
    writeFileSync(join(routerDir, 'unplugin.mjs'), 'throw new Error("production evaluated vue-router/unplugin")\n')
    const { setupTypedRouter } = await import('../src/pages/typed-router.ts')
    const originalAppDir = nuxt.options.appDir
    nuxt.options.appDir = probeRoot
    try {
      await expect(setupTypedRouter(nuxt, {
        originalPagePaths: new WeakMap(),
        resolvePages: () => Promise.reject(new Error('production scanned typed pages')),
      })).resolves.toBe(true)
    } finally {
      nuxt.options.appDir = originalAppDir
    }
  })
})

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

  async function prepare (rootDir: string, typedPages: boolean) {
    const buildDir = join(rootDir, '.nuxt')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: { _prepare: true, buildDir, experimental: { typedPages } },
    })
    onTestFinished(() => nuxt.close())

    rmSync(buildDir, { recursive: true, force: true })
    // templates are generated by the build, which needs `nuxt` installed in the project
    await runWithNuxtContext(nuxt, () => nuxt.callHook('app:templatesGenerated', {} as any, [], undefined))
    await writeTypes(nuxt)
    return { nuxt, buildDir }
  }

  it.each([true, false])('prepares without typed routes when the project has no vue-router (typedPages: %s)', async (typedPages) => {
    missingPackages.add('vue-router')

    const { buildDir } = await prepare(createProject(), typedPages)

    expect(ensureDependencyInstalled).toHaveBeenCalledWith('vue-router', expect.objectContaining({ dev: false }))
    expect(existsSync(join(buildDir, 'types/typed-router.d.ts'))).toBe(false)
    // a reference to a package that is not installed fails the user's typecheck
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).not.toContain('types="vue-router')
    expect(readFileSync(join(buildDir, 'tsconfig.json'), 'utf8')).not.toContain('vue-router/volar')
  })

  it.each([true, false])('prepares without typed routes when the project installs vue-router v4 (typedPages: %s)', async (typedPages) => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1023')
    onTestFinished(() => report.mockRestore())

    const { buildDir } = await prepare(createProject('4.6.4'), typedPages)

    expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: 'vue-router', version: '4.6.4' }))
    expect(existsSync(join(buildDir, 'types/typed-router.d.ts'))).toBe(false)
    expect(readFileSync(join(buildDir, 'nuxt.d.ts'), 'utf8')).not.toContain('types="vue-router')
  })

  it.each([
    [true, undefined],
    [true, '4.6.4'],
    [false, undefined],
    [false, '4.6.4'],
  ])('fails with the install command outside of prepare (typedPages: %s, vue-router: %s)', async (typedPages, version) => {
    if (!version) { missingPackages.add('vue-router') }

    await withDiagnosticsAsync(() => expect(loadNuxt({ cwd: createProject(version), ready: true, overrides: { experimental: { typedPages } } })).rejects.toMatchObject({
      name: 'NUXT_B1038',
      message: version
        ? `Pages need \`vue-router@${range}\`, but the project has \`vue-router@${version}\` installed.`
        : `Pages need \`vue-router@${range}\`, which the project does not have installed.`,
      fix: `Run \`npm i "vue-router@${range}"\` to install it.`,
    }), version ? ['NUXT_B1023', 'NUXT_B1038'] : 'NUXT_B1038')
  })
})

describe('content mapper', () => {
  const routerPlugin = 'vue-router/content-mapper/sfc-typed-router'

  /** A project with a page, and `@vue/content-mapper` installed when `installed` is set. */
  function createProject (installed = true) {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-typed-pages-mapper-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    // the workspace `vue-router` is the one the project resolves
    routerResolution.projectDir = pagesFixtureDir
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'app', private: true }))
    mkdirSync(join(rootDir, 'pages'), { recursive: true })
    writeFileSync(join(rootDir, 'pages/index.vue'), '<template><div /></template>\n')
    if (installed) {
      const dir = join(rootDir, 'node_modules/@vue/content-mapper')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@vue/content-mapper', version: '1.0.0', type: 'module', exports: './index.mjs' }))
      writeFileSync(join(dir, 'index.mjs'), 'export {}\n')
    }
    return rootDir
  }

  async function prepare (rootDir: string, overrides: Record<string, any> = {}) {
    const buildDir = join(rootDir, '.nuxt')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: { _prepare: true, buildDir, experimental: { typedPages: true }, ...overrides },
    })
    onTestFinished(() => nuxt.close())

    await runWithNuxtContext(nuxt, () => nuxt.callHook('app:templatesGenerated', {} as any, [], undefined))
    await writeTypes(nuxt)
    const read = (file: string) => JSON.parse(readFileSync(join(buildDir, file), 'utf8'))
    return { nuxt, app: read('tsconfig.app.json'), legacy: read('tsconfig.json') }
  }

  it('adds the typed router plugin to the content mapper', async () => {
    const rootDir = createProject()
    const { nuxt, app, legacy } = await prepare(rootDir)

    const [mapper] = app.contentMappers
    expect(mapper).toMatchObject({
      package: '@vue/content-mapper',
      extensions: ['.vue'],
      options: { plugins: [{ name: routerPlugin, options: { rootDir: nuxt.options.rootDir } }] },
    })
    expect(mapper.include).toEqual(app.include)
    expect(legacy.contentMappers[0].include).toEqual(legacy.include)
    // `vue-tsc` keeps using the Volar plugins
    expect(app.vueCompilerOptions.plugins).toContainEqual({ name: 'vue-router/volar/sfc-typed-router', options: { rootDir: nuxt.options.rootDir } })
  })

  it('does not duplicate a typed router plugin the user listed', async () => {
    const { app } = await prepare(createProject(), {
      typescript: { appTsConfig: { contentMappers: [{ package: '@vue/content-mapper', options: { plugins: [routerPlugin] } }] } },
    })

    expect(app.contentMappers).toHaveLength(1)
    expect(app.contentMappers[0].options.plugins).toEqual([routerPlugin])
  })

  it('leaves the content mapper out of the typed router when its plugin does not resolve', async () => {
    routerResolution.hidden.add(routerPlugin)
    const { app } = await prepare(createProject())

    expect(app.contentMappers[0].options).toBeUndefined()
  })

  it('does not configure the content mapper when it is not installed', async () => {
    const { app } = await prepare(createProject(false))

    expect(app.contentMappers).toBeUndefined()
  })
})
