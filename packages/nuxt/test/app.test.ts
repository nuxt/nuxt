import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { format } from 'node:util'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { dirname, join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { createApp, generateApp, invalidateAppStructure, resolveApp } from '../src/core/app.ts'
import { loadNuxt } from '../src/index.ts'

const repoRoot = await findWorkspaceDir()

describe('resolveApp', () => {
  afterAll(async () => {
    await rm(resolve(repoRoot, '.fixture'), { recursive: true, force: true })
  })
  it('resolves app with default configuration', async () => {
    const app = await getResolvedApp([])
    expect(app).toMatchInlineSnapshot(`
      {
        "components": [],
        "configs": [],
        "dir": "<rootDir>",
        "errorComponent": "<repoRoot>/packages/nuxt/src/app/components/nuxt-error-page.vue",
        "extensions": [
          ".mjs",
          ".js",
          ".cjs",
          ".mts",
          ".ts",
          ".cts",
          ".tsx",
          ".jsx",
          ".vue",
        ],
        "layouts": {},
        "mainComponent": "<repoRoot>/packages/nuxt/src/app/components/welcome.vue",
        "middleware": [
          {
            "global": true,
            "name": "manifest-route-rule",
            "path": "<repoRoot>/packages/nuxt/src/app/middleware/route-rules.ts",
          },
        ],
        "plugins": [
          {
            "mode": "client",
            "src": "<repoRoot>/packages/nuxt/src/app/plugins/revive-payload.client.ts",
          },
          {
            "mode": "client",
            "src": "<repoRoot>/packages/nuxt/src/app/plugins/navigation-repaint.client.ts",
          },
          {
            "mode": "client",
            "src": "<repoRoot>/packages/nuxt/src/app/plugins/check-outdated-build.client.ts",
          },
          {
            "mode": "server",
            "src": "<repoRoot>/packages/nuxt/src/app/plugins/revive-payload.server.ts",
          },
          {
            "mode": "client",
            "src": "<repoRoot>/packages/nuxt/src/app/plugins/deferred-prefetch.client.ts",
          },
          {
            "dependsOn": [],
            "filename": "components.plugin.mjs",
            "getContents": [Function],
            "mode": "all",
            "src": "<rootDir>/.nuxt/components.plugin.mjs",
          },
          {
            "mode": "server",
            "src": "<repoRoot>/packages/nuxt/src/head/runtime/plugins/unhead.server.ts",
          },
          {
            "mode": "client",
            "src": "<repoRoot>/packages/nuxt/src/head/runtime/plugins/unhead.client.ts",
          },
          {
            "mode": "all",
            "src": "<repoRoot>/packages/nuxt/src/app/plugins/router.ts",
          },
        ],
        "rootComponent": "<repoRoot>/packages/nuxt/src/app/components/nuxt-root.vue",
        "templates": [],
      }
    `)
  })

  it.each([
    [false, false],
    [true, true],
  ])('creates the client head from the streaming queue when ssrStreaming is %s', async (ssrStreaming, streamable) => {
    const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
    await mkdir(rootDir, { recursive: true })
    const nuxt = await loadNuxt({ cwd: rootDir, overrides: { experimental: { ssrStreaming } } })
    const template = nuxt.options.build.templates.find(t => t.filename === 'unhead-client.mjs')!
    const contents = await template.getContents!({ nuxt, app: createApp(nuxt), options: {} } as any)
    await nuxt.close()
    expect(contents.includes('createStreamableHead')).toBe(streamable)
  })

  it('does not register the deferred prefetch plugin when deferPrefetchHints is disabled', async () => {
    const app = await getResolvedApp([
      {
        name: 'nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ experimental: { deferPrefetchHints: false } })',
      },
    ])
    expect(app.plugins.some(p => !('getContents' in p) && p.src.includes('deferred-prefetch'))).toBe(false)
  })

  it('resolves layouts and middleware correctly', async () => {
    const app = await withDiagnosticsAsync(() => getResolvedApp([
      'middleware/index.ts',
      'middleware/auth/index.ts',
      'middleware/other.ts',
      'layouts/index.vue',
      'layouts/default/index.vue',
      'layouts/other.vue',
    ]), ['NUXT_B4009', 'NUXT_B4010'])
    // A folder index is named after its folder; `middleware/index.ts` has no name at all
    expect(app.middleware.filter(m => m.path.startsWith('<rootDir>'))).toMatchInlineSnapshot(`
      [
        {
          "global": false,
          "name": "auth",
          "path": "<rootDir>/middleware/auth/index.ts",
        },
        {
          "global": false,
          "name": "other",
          "path": "<rootDir>/middleware/other.ts",
        },
      ]
    `)
    expect(app.layouts).toMatchInlineSnapshot(`
      {
        "default": {
          "file": "<rootDir>/layouts/default/index.vue",
          "name": "default",
        },
        "other": {
          "file": "<rootDir>/layouts/other.vue",
          "name": "other",
        },
      }
    `)
  })

  it('resolves layer plugins in correct order', async () => {
    const app = await getResolvedApp([
      // layer 1
      'layer1/plugins/02.plugin.ts',
      'layer1/plugins/object-named.ts',
      'layer1/plugins/override-test.ts',
      'layer1/nuxt.config.ts',
      // layer 2
      'layer2/plugins/01.plugin.ts',
      'layer2/plugins/object-named.ts',
      'layer2/plugins/override-test.ts',
      'layer2/nuxt.config.ts',
      // final (user) layer
      'plugins/00.plugin.ts',
      'plugins/object-named.ts',
      {
        name: 'nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ extends: [\'./layer2\', \'./layer1\'] })',
      },
    ])
    const fixturePlugins = app.plugins.filter(p => !('getContents' in p) && p.src.includes('<rootDir>')).map(p => p.src)
    // TODO: support overriding named plugins
    expect(fixturePlugins).toMatchInlineSnapshot(`
      [
        "<rootDir>/layer1/plugins/02.plugin.ts",
        "<rootDir>/layer1/plugins/object-named.ts",
        "<rootDir>/layer1/plugins/override-test.ts",
        "<rootDir>/layer2/plugins/01.plugin.ts",
        "<rootDir>/layer2/plugins/object-named.ts",
        "<rootDir>/layer2/plugins/override-test.ts",
        "<rootDir>/plugins/00.plugin.ts",
        "<rootDir>/plugins/object-named.ts",
      ]
    `)
  })

  it('resolves plugins in nested local layer order (#34691)', async () => {
    const app = await getResolvedApp([
      'layers/layer-a/plugins/01.first.ts',
      'layers/layer-a/nuxt.config.ts',
      'layers/layer-b/plugins/70.second.ts',
      {
        name: 'layers/layer-b/nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ extends: [\'../layer-a\'] })',
      },
      {
        name: 'nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ extends: [\'./layers/layer-a\', \'./layers/layer-b\'] })',
      },
    ])

    const plugins = app.plugins
      .filter(p => !('getContents' in p) && p.src.includes('<rootDir>/layers/'))
      .map(p => p.src)

    expect(plugins).toEqual([
      '<rootDir>/layers/layer-a/plugins/01.first.ts',
      '<rootDir>/layers/layer-b/plugins/70.second.ts',
    ])
  })

  it('resolves layer middleware in correct order', async () => {
    const app = await getResolvedApp([
      // layer 1
      'layer1/middleware/global.global.ts',
      'layer1/middleware/named-from-layer.ts',
      'layer1/middleware/named-override.ts',
      'layer1/nuxt.config.ts',
      // layer 2
      'layer2/middleware/global.global.ts',
      'layer2/middleware/named-from-layer.ts',
      'layer2/middleware/named-override.ts',
      'layer2/plugins/override-test.ts',
      'layer2/nuxt.config.ts',
      // final (user) layer
      'middleware/named-override.ts',
      'middleware/named.ts',
      {
        name: 'nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ extends: [\'./layer2\', \'./layer1\'] })',
      },
    ])
    const fixtureMiddleware = app.middleware.filter(p => p.path.includes('<rootDir>')).map(p => p.path)
    // TODO: fix this
    expect(fixtureMiddleware).toMatchInlineSnapshot(`
      [
        "<rootDir>/layer2/middleware/global.global.ts",
        "<rootDir>/layer2/middleware/named-from-layer.ts",
        "<rootDir>/middleware/named-override.ts",
        "<rootDir>/middleware/named.ts",
      ]
    `)
  })

  it('resolves layer layouts correctly', async () => {
    const app = await getResolvedApp([
      // layer 1
      'layer1/layouts/default.vue',
      'layer1/layouts/layer.vue',
      'layer1/nuxt.config.ts',
      // layer 2
      'layer2/layouts/default.vue',
      'layer2/layouts/layer.vue',
      'layer2/nuxt.config.ts',
      // final (user) layer
      'layouts/default.vue',
      {
        name: 'nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ extends: [\'./layer2\', \'./layer1\'] })',
      },
    ])
    expect(app.layouts).toMatchInlineSnapshot(`
      {
        "default": {
          "file": "<rootDir>/layouts/default.vue",
          "name": "default",
        },
        "layer": {
          "file": "<rootDir>/layer2/layouts/layer.vue",
          "name": "layer",
        },
      }
    `)
  })

  it('resolves layer app configs in order', async () => {
    const app = await getResolvedApp([
      'layer/app.config.ts',
      'layer/nuxt.config.ts',
      'app.config.ts',
      {
        name: 'nuxt.config.ts',
        contents: 'export default defineNuxtConfig({ extends: [\'./layer\'] })',
      },
    ])
    expect(app.configs).toMatchInlineSnapshot(`
      [
        "<rootDir>/app.config.ts",
        "<rootDir>/layer/app.config.ts",
      ]
    `)
  })

  it('resolves nested layouts correctly', async () => {
    const app = await getResolvedApp([
      'layouts/default.vue',
      'layouts/some/layout.vue',
      'layouts/SomeOther.vue',
      'layouts/SomeOther/Thing/Index.vue',
      'layouts/thing/thing/thing.vue',
      'layouts/desktop-base/base.vue',
      'layouts/some.vue',
      'layouts/SomeOther/layout.ts',
    ])
    expect(app.layouts).toMatchInlineSnapshot(`
      {
        "default": {
          "file": "<rootDir>/layouts/default.vue",
          "name": "default",
        },
        "desktop-base": {
          "file": "<rootDir>/layouts/desktop-base/base.vue",
          "name": "desktop-base",
        },
        "some": {
          "file": "<rootDir>/layouts/some.vue",
          "name": "some",
        },
        "some-layout": {
          "file": "<rootDir>/layouts/some/layout.vue",
          "name": "some-layout",
        },
        "some-other": {
          "file": "<rootDir>/layouts/SomeOther.vue",
          "name": "some-other",
        },
        "some-other-layout": {
          "file": "<rootDir>/layouts/SomeOther/layout.ts",
          "name": "some-other-layout",
        },
        "some-other-thing": {
          "file": "<rootDir>/layouts/SomeOther/Thing/Index.vue",
          "name": "some-other-thing",
        },
        "thing": {
          "file": "<rootDir>/layouts/thing/thing/thing.vue",
          "name": "thing",
        },
      }
    `)
  })

  it('does not allow parallel access to freshly created app components', async () => {
    const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
    await mkdir(join(rootDir, 'app/layouts'), { recursive: true })
    await mkdir(join(rootDir, 'app/middleware'), { recursive: true })
    await mkdir(join(rootDir, 'app/plugins'), { recursive: true })

    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
    await writeFile(join(rootDir, 'app/layouts/default.vue'), '<template><div>Default Layout</div></template>')
    await writeFile(join(rootDir, 'app/middleware/global.global.ts'), 'export default defineNuxtRouteMiddleware(() => {})')
    await writeFile(join(rootDir, 'app/plugins/my-plugin.ts'), 'export default defineNuxtPlugin(() => {})')

    const nuxt = await loadNuxt({ cwd: rootDir })
    const _app = createApp(nuxt)
    const app = new Proxy(_app, {
      get (target, p, receiver) {
        return Reflect.get(target, p, receiver)
      },
      set (target, p, newValue, receiver) {
        if (p === 'middleware' || p === 'plugins') {
          expect(newValue).not.toEqual([])
        }
        if (p === 'layouts') {
          expect(newValue).not.toEqual({})
        }
        return Reflect.set(target, p, newValue, receiver)
      },
    })

    await resolveApp(nuxt, app)

    await nuxt.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('reuses the previous resolution in dev until the app structure is invalidated', async () => {
    const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
    await mkdir(join(rootDir, 'app/layouts'), { recursive: true })
    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
    await writeFile(join(rootDir, 'app/layouts/default.vue'), '<template><div /></template>')

    const nuxt = await loadNuxt({ cwd: rootDir, overrides: { dev: true } })
    const app = createApp(nuxt)

    let resolutions = 0
    nuxt.hook('app:resolve', () => { resolutions++ })

    try {
      await resolveApp(nuxt, app)
      expect(resolutions).toBe(1)

      await resolveApp(nuxt, app)
      expect(resolutions).toBe(1)

      await writeFile(join(rootDir, 'app/layouts/other.vue'), '<template><div /></template>')
      invalidateAppStructure(nuxt)

      await resolveApp(nuxt, app)
      expect(resolutions).toBe(2)
      expect(Object.keys(app.layouts).sort()).toEqual(['default', 'other'])
    } finally {
      await nuxt.close()
      await rm(rootDir, { recursive: true, force: true })
    }
  })

  it('does not cache the resolution when it fails', async () => {
    const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
    await mkdir(rootDir, { recursive: true })
    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')

    const nuxt = await loadNuxt({ cwd: rootDir, overrides: { dev: true } })
    const app = createApp(nuxt)

    let shouldThrow = true
    let resolutions = 0
    nuxt.hook('app:resolve', () => {
      resolutions++
      if (shouldThrow) { throw new Error('boom') }
    })

    try {
      await expect(resolveApp(nuxt, app)).rejects.toThrow('boom')

      shouldThrow = false
      await resolveApp(nuxt, app)
      expect(resolutions).toBe(2)
    } finally {
      await nuxt.close()
      await rm(rootDir, { recursive: true, force: true })
    }
  })
})

describe('generateApp template diagnostics', () => {
  it('reports coded diagnostics once, without the generic NUXT_B1001 wrapper', async () => {
    const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
    await mkdir(rootDir, { recursive: true })
    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
    // a directory as `src` passes the existence check in `normalizeTemplate` but fails on read
    await mkdir(join(rootDir, 'unreadable-template.mjs'))

    const nuxt = await loadNuxt({ cwd: rootDir })
    nuxt.hook('app:templates', (app) => {
      app.templates.push(
        { filename: 'bad-src.mjs', src: join(rootDir, 'unreadable-template.mjs') },
        { filename: 'bad-contents.mjs', getContents: () => { throw new Error('boom') } },
      )
    })
    const app = createApp(nuxt)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await generateApp(nuxt, app, { filter: t => t.filename === 'bad-src.mjs' || t.filename === 'bad-contents.mjs' })
      const warnings = warn.mock.calls.map(call => format(...call))
      const errors = error.mock.calls.map(call => format(...call))
      // unreadable `src` keeps its specific diagnostic
      expect(errors.filter(m => m.includes('NUXT_B1002'))).toHaveLength(1)
      expect(warnings.filter(m => m.includes('NUXT_B1002'))).toHaveLength(0)
      // only uncoded failures (e.g. from `getContents`) get the generic diagnostic
      expect(warnings.filter(m => m.includes('NUXT_B1001'))).toHaveLength(1)
      expect(errors.filter(m => m.includes('NUXT_B1001'))).toHaveLength(0)
    } finally {
      warn.mockRestore()
      error.mockRestore()
      await nuxt.close()
      await rm(rootDir, { recursive: true, force: true })
    }
  })
})

async function getResolvedApp (files: Array<string | { name: string, contents: string }>) {
  const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
  await mkdir(rootDir, { recursive: true })
  for (const file of files) {
    const filename = typeof file === 'string' ? join(rootDir, file) : join(rootDir, file.name)
    await mkdir(dirname(filename), { recursive: true })
    await writeFile(filename, typeof file === 'string' ? '' : file.contents || '')
  }

  const nuxt = await loadNuxt({ cwd: rootDir })
  const app = createApp(nuxt)
  await resolveApp(nuxt, app)

  const normaliseToRepo = (id?: string | null) =>
    id?.replace(rootDir, '<rootDir>').replace(repoRoot, '<repoRoot>').replace(/.*node_modules\//, '')

  app.dir = normaliseToRepo(app.dir)!

  const componentKeys = ['rootComponent', 'errorComponent', 'mainComponent'] as const
  for (const _key of componentKeys) {
    const key = _key as typeof componentKeys[number]
    app[key] = normaliseToRepo(app[key])
  }
  for (const plugin of app.plugins) {
    plugin.src = normaliseToRepo(plugin.src)!
    // @ts-expect-error untyped symbol
    delete plugin[Symbol.for('nuxt plugin')]
  }
  for (const mw of app.middleware) {
    mw.path = normaliseToRepo(mw.path)!
  }

  for (const layout of Object.values(app.layouts)) {
    layout.file = normaliseToRepo(layout.file)!
  }

  app.configs = app.configs.map(config => normaliseToRepo(config)!)

  await nuxt.close()

  return app
}
