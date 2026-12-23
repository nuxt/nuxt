import { rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

import type { FSWatcher } from 'vite'
import type { Nuxt, ResolvedNuxtTemplate } from 'nuxt/schema'
import { join, relative, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { build, loadNuxt } from 'nuxt'

import { captureConsole } from '../../../test/capture-console.ts'
import type { ConsoleCapture } from '../../../test/capture-console.ts'
import { linkWorkspacePackages } from '../../../test/link-workspace-packages.ts'
import { resolvePathsToWatch } from '../src/core/builder.ts'

describe('builder:watch', { concurrent: false, timeout: 60_000 }, async () => {
  const tmpDir = join(await findWorkspaceDir(), '.test/builder-watch')
  const cacheDir = join(await findWorkspaceDir(), '.test/builder-watch-vite-cache')
  beforeEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(join(tmpDir, 'project/node_modules'), { recursive: true })
  })
  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 3 })
    await rm(cacheDir, { recursive: true, force: true, maxRetries: 3 })
  })
  const watcherStrategies = ['chokidar', 'chokidar-granular', 'parcel'] as const
  it.each(watcherStrategies)('should restart Nuxt when a file is added with %s strategy', async (watcher) => {
    const rootDir = join(tmpDir, 'project')
    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        experimental: { watcher },
        dev: true,
        vite: { cacheDir },
        watch: ['test', join(rootDir, 'other'), resolve(rootDir, '../higher')],
      },
    })
    let restarts = 0
    const events: string[] = []
    const probe = join(rootDir, 'probe')

    nuxt.hook('restart', () => { restarts++ })
    nuxt.hook('builder:watch', (event, path) => {
      if (event === 'add' && path !== probe) {
        events.push(relative(rootDir, path))
      }
    })

    await build(nuxt)

    // Watchers drop events that happen before they are ready, so keep re-creating a probe
    // file until one of them is seen.
    let probeSeen = false
    nuxt.hooks.hookOnce('builder:watch', () => { probeSeen = true })
    await vi.waitFor(() => {
      rmSync(probe, { force: true })
      writeFileSync(probe, 'probe')
      expect(probeSeen).toBe(true)
    }, { timeout: 8000, interval: 250 })

    writeFileSync(resolve(rootDir, '../higher'), 'something')
    writeFileSync(join(rootDir, 'test'), 'something')
    writeFileSync(join(rootDir, 'other'), 'something')
    await vi.waitFor(() => expect(events).toHaveLength(3), { timeout: 8000 })

    await nuxt.close()

    // A file creation may surface as both `add` and `change`, each of which restarts.
    expect.soft(restarts).toBeGreaterThanOrEqual(3)
    expect.soft(events.sort()).toStrictEqual([
      '../higher',
      'other',
      'test',
    ])
  })

  // skipping parcel as it can miss writes in any subdirectory, `app/` included
  it.each(['chokidar', 'chokidar-granular', 'builder'] as const)('should watch the shared directory with %s strategy', async (watcher) => {
    const rootDir = join(tmpDir, 'project')
    // with an `app/` directory, `srcDir` is `app/` and `shared/` sits outside it
    await mkdir(join(rootDir, 'app'), { recursive: true })
    await mkdir(join(rootDir, 'shared'), { recursive: true })
    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        experimental: { watcher },
        dev: true,
        vite: { cacheDir },
      },
    })
    const probe = join(rootDir, 'shared/probe.ts')
    let probeSeen = false
    nuxt.hook('builder:watch', (_event, path) => {
      if (path === probe) { probeSeen = true }
    })

    await build(nuxt)

    await vi.waitFor(() => {
      rmSync(probe, { force: true })
      writeFileSync(probe, 'export const probe = 1')
      expect(probeSeen).toBe(true)
    }, { timeout: 8000, interval: 250 })

    const dtsProbe = join(rootDir, 'shared/types/decl.d.ts')
    await mkdir(join(rootDir, 'shared/types'), { recursive: true })
    let dtsSeen = false
    nuxt.hook('builder:watch', (_event, path) => {
      if (path === dtsProbe) { dtsSeen = true }
    })
    await vi.waitFor(() => {
      rmSync(dtsProbe, { force: true })
      writeFileSync(dtsProbe, 'export interface WatchedDecl { a: string }\n')
      expect(dtsSeen).toBe(true)
    }, { timeout: 8000, interval: 250 })

    await nuxt.close()
  })

  it('does not trigger a full template rebuild when a declaration file changes', async () => {
    const rootDir = join(tmpDir, 'project')
    await mkdir(join(rootDir, 'app/pages'), { recursive: true })
    await writeFile(join(rootDir, 'app/pages/index.vue'), '<template><div>index</div></template>')

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        dev: true,
        _prepare: true,
        experimental: { watcher: 'chokidar' },
      },
    })
    await build(nuxt)

    let generations = 0
    nuxt.hook('app:templates', () => { generations++ })

    await nuxt.callHook('builder:watch', 'add', 'app.d.ts')
    await nuxt.callHook('builder:watch', 'change', 'app.d.ts')
    await nuxt.callHook('builder:watch', 'unlink', 'app.d.ts')
    expect(generations).toBe(0)

    await nuxt.close()
  })

  it('should only recompile templates that can be affected by a changed file', async () => {
    const rootDir = join(tmpDir, 'project')
    await mkdir(join(rootDir, 'app/pages'), { recursive: true })
    await mkdir(join(rootDir, 'app/components'), { recursive: true })
    await writeFile(join(rootDir, 'app/pages/index.vue'), '<template><div>index</div></template>')
    await writeFile(join(rootDir, 'app/components/Foo.vue'), '<template><div>foo</div></template>')

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        dev: true,
        _prepare: true,
        experimental: { watcher: 'chokidar' },
      },
    })

    // `app:templatesGenerated` only fires when generated output differs, so without a template
    // whose output actually changes the selection for a page change is never reported
    let pageDependentOutput = 'initial'
    nuxt.options.build.templates.push({
      filename: 'test-page-dependent.mjs',
      dependsOn: ['pages'],
      getContents: () => `export default ${JSON.stringify(pageDependentOutput)}`,
    })

    await build(nuxt)

    let generations = 0
    const selections: Array<string[] | undefined> = []
    nuxt.hook('app:templates', () => { generations++ })
    nuxt.hook('app:templatesGenerated', (app, _templates, options) => {
      selections.push(options?.filter ? app.templates.filter(t => options.filter!(t as ResolvedNuxtTemplate<any>)).map(t => t.filename!).sort() : undefined)
    })

    await nuxt.callHook('builder:watch', 'change', 'components/Foo.vue')
    expect.soft(generations).toBe(0)
    expect.soft(selections).toStrictEqual([])

    pageDependentOutput = 'changed'
    await nuxt.callHook('builder:watch', 'change', 'pages/index.vue')
    // regenerating a template whose output changed makes the imports module refresh its own
    // templates in turn, so more than one generation can be recorded here
    expect.soft(generations).toBeGreaterThan(0)
    expect.soft(selections[0]).toContain('routes.mjs')
    expect.soft(selections[0]).toContain('test-page-dependent.mjs')
    expect.soft(selections[0]).not.toContain('components.plugin.mjs')

    await nuxt.close()
  })

  it('should recompile templates affected by a change in a local layer', async () => {
    const rootDir = join(tmpDir, 'project')
    const layerDir = join(tmpDir, 'layer')
    await mkdir(join(rootDir, 'app'), { recursive: true })
    await mkdir(join(layerDir, 'app/pages'), { recursive: true })
    await mkdir(join(layerDir, 'app/plugins'), { recursive: true })
    await writeFile(join(layerDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({})')
    await writeFile(join(layerDir, 'app/pages/from-layer.vue'), '<template><div>layer</div></template>')
    await writeFile(join(layerDir, 'app/plugins/from-layer.ts'), 'export default defineNuxtPlugin(() => {})')

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        dev: true,
        _prepare: true,
        extends: [layerDir],
        experimental: { watcher: 'chokidar' },
      },
    })

    const layerPage = join(layerDir, 'app/pages/from-layer.vue')
    const layerPlugin = join(layerDir, 'app/plugins/from-layer.ts')

    await build(nuxt)

    // the layer's files must be resolved under their own absolute paths for the filter to match
    expect.soft(nuxt.apps.default!.pages?.map(p => p.file)).toContain(layerPage)
    expect.soft(nuxt.apps.default!.plugins.map(p => p.src)).toContain(layerPlugin)

    const selections: Array<string[] | undefined> = []
    nuxt.hook('app:templatesGenerated', (app, _templates, options) => {
      selections.push(options?.filter ? app.templates.filter(t => options.filter!(t as ResolvedNuxtTemplate<any>)).map(t => t.filename!).sort() : undefined)
    })

    let pageDependentOutput = 'initial'
    let pluginDependentOutput = 'initial'
    nuxt.options.build.templates.push(
      {
        filename: 'test-layer-page-dependent.mjs',
        dependsOn: ['pages'],
        getContents: () => `export default ${JSON.stringify(pageDependentOutput)}`,
      },
      {
        filename: 'test-layer-plugin-dependent.mjs',
        dependsOn: ['plugins'],
        getContents: () => `export default ${JSON.stringify(pluginDependentOutput)}`,
      },
    )

    pageDependentOutput = 'changed'
    await nuxt.callHook('builder:watch', 'change', layerPage)
    expect.soft(selections.at(-1)).toContain('test-layer-page-dependent.mjs')
    expect.soft(selections.at(-1)).not.toContain('test-layer-plugin-dependent.mjs')

    pluginDependentOutput = 'changed'
    await nuxt.callHook('builder:watch', 'change', layerPlugin)
    expect.soft(selections.at(-1)).toContain('test-layer-plugin-dependent.mjs')
    expect.soft(selections.at(-1)).not.toContain('test-layer-page-dependent.mjs')

    await nuxt.close()
  })

  it('should restart Nuxt when a file is added with builder strategy', async () => {
    const rootDir = join(tmpDir, 'project')
    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        experimental: { watcher: 'builder' },
        dev: true,
        vite: { cacheDir },
        watch: ['test', join(rootDir, 'other'), resolve(rootDir, '../higher')],
      },
    })
    const targets = new Set(['../higher', 'other', 'test'])
    const seenAdds = new Set<string>()
    let resolveAll: () => void
    const allSeen = new Promise<void>((resolve) => { resolveAll = resolve })

    nuxt.hook('builder:watch', (event, path) => {
      if (event !== 'add') { return }
      const rel = relative(rootDir, path)
      if (targets.has(rel) && !seenAdds.has(rel)) {
        seenAdds.add(rel)
        if (seenAdds.size === targets.size) { resolveAll() }
      }
    })

    let viteWatcher: FSWatcher | undefined
    nuxt.hook('vite:serverCreated', (server) => {
      viteWatcher = server.watcher
    })

    await build(nuxt)

    const watcher = viteWatcher!
    if (!(watcher as FSWatcher & { _readyEmitted?: boolean })._readyEmitted) {
      await new Promise<void>(r => watcher.once('ready', r))
    }

    writeFileSync(resolve(rootDir, '../higher'), 'something')
    writeFileSync(join(rootDir, 'test'), 'something')
    writeFileSync(join(rootDir, 'other'), 'something')
    await allSeen

    await nuxt.close()

    expect.soft([...seenAdds].sort()).toStrictEqual([
      '../higher',
      'other',
      'test',
    ])
  })
})

describe('plugin dependencies', { timeout: 60_000 }, async () => {
  const rootDir = join(await findWorkspaceDir(), '.test/plugin-dependencies/project')
  let logs: ConsoleCapture
  beforeEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
    await mkdir(join(rootDir, 'node_modules'), { recursive: true })
    await mkdir(join(rootDir, 'app/plugins'), { recursive: true })
    logs = captureConsole()
  })

  afterEach(() => {
    logs.restore()
  })

  afterAll(async () => {
    await rm(resolve(rootDir, '..'), { recursive: true, force: true, maxRetries: 3 })
  })

  async function buildWith (plugins: Record<string, string>, _prepare: boolean, check: (result: Promise<void>, nuxt: Nuxt) => Promise<void>) {
    for (const [file, contents] of Object.entries(plugins)) {
      await writeFile(join(rootDir, 'app/plugins', file), contents)
    }
    const nuxt = await loadNuxt({ cwd: rootDir, ready: true, overrides: { dev: false, _prepare } })
    try {
      await check(build(nuxt), nuxt)
    } finally {
      await nuxt.close()
    }
  }

  const cycle = {
    'a.ts': 'export default defineNuxtPlugin({ name: \'a\', dependsOn: [\'b\'] })\n',
    'b.ts': 'export default defineNuxtPlugin({ name: \'b\', dependsOn: [\'a\'] })\n',
  }

  it('fails a production build when plugins depend on each other in a cycle', async () => {
    await buildWith(cycle, false, result => expect(result).rejects.toThrow(/Circular dependency detected in plugins: a -> b -> a\./))
    logs.expectDiagnostics('NUXT_B2009')
  })

  it('ignores the dependency that closes a cycle in `nuxt prepare`', async () => {
    await buildWith(cycle, true, async (result, nuxt) => {
      await expect(result).resolves.toBeUndefined()
      const contents = nuxt.vfs[join(nuxt.options.buildDir, 'plugins.client.mjs')]!
      expect(contents.indexOf('/plugins/b.ts')).toBeGreaterThan(-1)
      expect(contents.indexOf('/plugins/b.ts')).toBeLessThan(contents.indexOf('/plugins/a.ts'))
    })
    logs.expectDiagnostics(['NUXT_B2009', 'NUXT_B2009'])
  })

  it('builds for production with a warning when plugin metadata cannot be statically analysed', async () => {
    await buildWith({
      'dynamic.ts': 'const createPlugin = (name: string) => ({ name, setup () {} })\nexport default defineNuxtPlugin(createPlugin(\'dynamic\'))\n',
    }, false, result => expect(result).resolves.toBeUndefined())
    expect(logs.messages()).toEqual([expect.stringMatching(/^\[NUXT_B2013\] The plugin passed to `defineNuxtPlugin` is a `CallExpression`[\s\S]*sources: \S*dynamic\.ts$/)])
  })
})

describe('resolvePathsToWatch', () => {
  function createStubNuxt (watch: string[]) {
    const rootDir = '/x/project'
    const options = { rootDir, srcDir: '/x/project/app', alias: {}, dir: {}, watch }
    return {
      options: {
        ...options,
        _layers: [
          { cwd: rootDir, config: { rootDir } },
          { cwd: '/x/foo-bar', config: { rootDir: '/x/foo-bar', srcDir: '/x/foo-bar/app' } },
        ],
      },
    } as unknown as Nuxt
  }

  it('keeps layer directories that share a name prefix with a watched path', () => {
    const paths = resolvePathsToWatch(createStubNuxt(['../../foo']))
    expect([...paths]).toContain('/x/foo-bar/app/')
    expect([...paths]).toContain('/x/foo')
  })

  it('keeps watched paths that share a name prefix with each other', () => {
    const paths = resolvePathsToWatch(createStubNuxt(['/y/foo', '/y/foo-bar']))
    expect([...paths]).toContain('/y/foo')
    expect([...paths]).toContain('/y/foo-bar')
  })

  it('replaces directories nested in a watched path', () => {
    const paths = resolvePathsToWatch(createStubNuxt(['../../foo-bar']))
    expect([...paths]).toContain('/x/foo-bar')
    expect([...paths]).not.toContain('/x/foo-bar/app/')
  })

  it('skips watched paths that are already covered', () => {
    const paths = resolvePathsToWatch(createStubNuxt(['components', '/x/project/app']))
    expect([...paths]).toContain('/x/project/app/')
    expect([...paths]).not.toContain('/x/project/app/components')
    expect([...paths]).not.toContain('/x/project/app')
  })

  it('keeps a watched path that is listed twice', () => {
    const paths = resolvePathsToWatch(createStubNuxt(['../../foo-bar', '../../foo-bar']))
    expect([...paths].filter(path => path.startsWith('/x/foo-bar'))).toEqual(['/x/foo-bar'])
  })
})

describe('cold build type generation', { timeout: 60_000 }, () => {
  let logs: ConsoleCapture
  beforeEach(() => {
    logs = captureConsole()
  })
  afterEach(() => {
    logs.restore()
    logs.expectNoLogs()
  })

  it('overlaps cold type generation with templates and finishes writing tsconfigs before bundling', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-types-overlap-'))
    await linkWorkspacePackages(root)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let templatesStarted = false
    let bundled = false
    const nuxt = await loadNuxt({
      cwd: root,
      ready: true,
      overrides: {
        dev: false,
        devtools: { enabled: false },
        experimental: { buildCache: false },
        builder: {
          meta: { serverEnvironment: true },
          async bundle (nuxt) {
            const config = JSON.parse(await readFile(join(nuxt.options.typesDir, 'tsconfig.app.json'), 'utf8'))
            expect(config.compilerOptions.paths['#overlap-probe']).toEqual(['./overlap-probe'])
            bundled = true
          },
        },
      },
    })
    let typesStarted = false
    nuxt.hook('prepare:types', async ({ tsConfig }) => {
      typesStarted = true
      await gate
      tsConfig.compilerOptions ||= {}
      tsConfig.compilerOptions.paths ||= {}
      tsConfig.compilerOptions.paths['#overlap-probe'] = ['./overlap-probe']
    })
    nuxt.hook('app:templates', async () => {
      await vi.waitFor(() => expect(typesStarted).toBe(true))
      templatesStarted = true
    })
    const building = build(nuxt)
    building.catch(() => {})
    try {
      try {
        await vi.waitFor(() => expect(templatesStarted).toBe(true))
        expect(bundled).toBe(false)
      } finally {
        release()
        await building
      }
      expect(bundled).toBe(true)
    } finally {
      await nuxt.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('overlaps builder preload with templates before bundling', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-builder-preload-'))
    await linkWorkspacePackages(root)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started = false
    let finished = false
    let templatesStarted = false
    let bundled = false
    const builder = {
      meta: { serverEnvironment: true },
      async preload () {
        started = true
        await gate
        finished = true
      },
      bundle () {
        expect(finished).toBe(true)
        bundled = true
        return Promise.resolve()
      },
    }
    const nuxt = await loadNuxt({
      cwd: root,
      ready: true,
      overrides: {
        dev: false,
        devtools: { enabled: false },
        experimental: { buildCache: false },
        builder,
      },
    })
    nuxt.hook('app:templates', () => { templatesStarted = true })
    const building = build(nuxt)
    building.catch(() => {})
    try {
      try {
        await vi.waitFor(() => expect(templatesStarted).toBe(true))
        expect(started).toBe(true)
        expect(finished).toBe(false)
        expect(bundled).toBe(false)
      } finally {
        release()
        await building
      }
      expect(bundled).toBe(true)
    } finally {
      await nuxt.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reports a builder preload failure through build:error', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-preload-error-'))
    await linkWorkspacePackages(root)
    const failure = new Error('implementation import failed')
    const errors: unknown[] = []
    const nuxt = await loadNuxt({
      cwd: root,
      ready: true,
      overrides: {
        dev: false,
        devtools: { enabled: false },
        experimental: { buildCache: false },
        builder: {
          meta: { serverEnvironment: true },
          preload: () => Promise.reject(failure),
          bundle: () => Promise.resolve(),
        } as any,
      },
    })
    nuxt.hook('build:error', (error) => { errors.push(error) })
    try {
      await expect(build(nuxt)).rejects.toThrow('implementation import failed')
      expect(errors).toEqual([failure])
    } finally {
      await nuxt.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('waits for pending cold type generation to settle before rejecting when app generation fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-types-error-settle-'))
    await linkWorkspacePackages(root)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let typesStarted = false
    let typesSettled = false
    let appResolveThrew = false
    let buildSettled = false
    const nuxt = await loadNuxt({
      cwd: root,
      ready: true,
      overrides: {
        dev: false,
        devtools: { enabled: false },
        experimental: { buildCache: false },
        builder: {
          meta: { serverEnvironment: true },
          bundle: () => Promise.resolve(),
        },
      },
    })
    nuxt.hook('prepare:types', async () => {
      typesStarted = true
      await gate
      typesSettled = true
    })
    nuxt.hook('app:resolve', async () => {
      await vi.waitFor(() => expect(typesStarted).toBe(true), { timeout: 10_000 })
      appResolveThrew = true
      throw new Error('app resolve failed')
    })
    const building = build(nuxt).then(
      () => { buildSettled = true },
      (err) => {
        buildSettled = true
        throw err
      },
    )
    building.catch(() => {})
    try {
      await vi.waitFor(() => expect(appResolveThrew).toBe(true), { timeout: 10_000 })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(buildSettled).toBe(false)
      release()
      await expect(building).rejects.toThrow('app resolve failed')
      expect(typesSettled).toBe(true)
    } finally {
      release()
      await nuxt.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
