import { fileURLToPath } from 'node:url'
import fsp from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import { exec } from 'tinyexec'
import { glob } from 'tinyglobby'
import { dirname, join, relative, resolve } from 'pathe'

describe.skipIf(process.env.SKIP_BUNDLE_SIZE === 'true' || process.env.ECOSYSTEM_CI)('minimal nuxt application', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/minimal', import.meta.url))
  const pagesRootDir = fileURLToPath(new URL('./fixtures/minimal-pages', import.meta.url))
  const spaRootDir = fileURLToPath(new URL('./fixtures/spa', import.meta.url))

  beforeAll(async () => {
    await Promise.all([
      exec('pnpm', ['nuxt', 'build', rootDir], { nodeOptions: { env: { EXTERNAL_VUE: 'false' } } }),
      exec('pnpm', ['nuxt', 'build', rootDir], { nodeOptions: { env: { EXTERNAL_VUE: 'true' } } }),
      exec('pnpm', ['nuxt', 'build', rootDir, '--envName', 'vite-server']),
      exec('pnpm', ['nuxt', 'build', pagesRootDir]),
      exec('pnpm', ['nuxt', 'build', spaRootDir]),
    ])
  }, 120 * 1000)

  // Identical behaviour between inline/external vue options as this should only affect the server build

  it('default client bundle size', async () => {
    const [clientStats, clientStatsInlined] = await Promise.all((['.output', '.output-inline'])
      .map(outputDir => analyzeSizes(['**/*.js'], join(rootDir, outputDir, 'public'), rootDir)))

    expect.soft(roundToKilobytes(clientStats!.totalBytes)).toMatchInlineSnapshot(`"103k"`)
    expect.soft(roundToKilobytes(clientStatsInlined!.totalBytes)).toMatchInlineSnapshot(`"103k"`)

    const entry = await fsp.readFile(join(rootDir, '.output/public', clientStats!.files.find(f => f.startsWith('_nuxt/entry'))!), 'utf8')
    expect(entry).not.toContain('[ofetch] global.fetch is not supported')

    const files = new Set([...clientStats!.files, ...clientStatsInlined!.files].map(f => f.replace(/\..*\.js/, '.js')))

    expect([...files]).toMatchInlineSnapshot(`
      [
        "_nuxt/entry.js",
      ]
    `)
  })

  it('does not ship payload revival machinery in a spa build', async () => {
    const clientStats = await analyzeSizes(['**/*.js'], join(spaRootDir, '.output/public'), spaRootDir)

    expect.soft(roundToKilobytes(clientStats!.totalBytes)).toMatchInlineSnapshot(`"97.8k"`)

    const contents = await Promise.all(
      (await glob(['**/*.js'], { cwd: join(spaRootDir, '.output/public') }))
        .map(file => fsp.readFile(join(spaRootDir, '.output/public', file), 'utf8')),
    )
    const bundle = contents.join('\n')

    expect(bundle).not.toContain('nuxt:revive-payload:client')
    expect(bundle).not.toContain('EmptyShallowRef')
  })

  it('does not ship the app in the server bundle of a spa build', async () => {
    const server = (await Promise.all(
      (await glob(['**/*.mjs'], { cwd: join(spaRootDir, '.output/server') }))
        .map(file => fsp.readFile(join(spaRootDir, '.output/server', file), 'utf8')),
    )).join('\n')
    const client = await readClientBundle(join(spaRootDir, '.output/public'))

    expect(server).not.toContain('Hello World!')
    expect(client).toContain('Hello World!')
  })

  it.each([
    ['ssr', rootDir],
    ['spa', spaRootDir],
  ])('moves the static head of the app component to the server renderer (%s)', async (_, dir) => {
    const server = (await Promise.all(
      (await glob(['**/*.mjs'], { cwd: join(dir, '.output/server') }))
        .map(file => fsp.readFile(join(dir, '.output/server', file), 'utf8')),
    )).join('\n')
    const client = await readClientBundle(join(dir, '.output/public'))

    expect(server).toContain('A static description')
    expect(client).not.toContain('A static description')
    expect(client).not.toContain('tags:afterResolve')
  })

  it('default client bundle size (pages)', async () => {
    const clientStats = await analyzeSizes(['**/*.js'], join(pagesRootDir, '.output/public'), pagesRootDir)

    expect.soft(roundToKilobytes(clientStats!.totalBytes)).toMatchInlineSnapshot(`"198k"`)

    const files = clientStats!.files.map(f => f.replace(/\..*\.js/, '.js'))

    expect([...files]).toMatchInlineSnapshot(`
      [
        "_nuxt/a.js",
        "_nuxt/client-component.js",
        "_nuxt/default.js",
        "_nuxt/entry.js",
        "_nuxt/pages.js",
        "_nuxt/server-component.js",
      ]
    `)
  })

  it('does not ship payload prefetch machinery when payload extraction is disabled', async () => {
    const client = await readClientBundle(join(pagesRootDir, '.output/public'))

    expect(client).not.toContain('NUXT_E7003')
  })

  it('does not ship payload route rule matching when no route extracts a payload at runtime', async () => {
    const server = await readServerBundle(join(rootDir, '.output/server'))

    expect(server).toContain('/__nuxt_error')
    expect(server).not.toContain('/__nuxt_error/_payload.json')
  })

  it('does not ship payload request resolution in the renderer when no route extracts a payload at runtime', async () => {
    const renderer = await fsp.readFile(join(rootDir, '.output/server/chunks/routes/renderer.mjs'), 'utf8')

    expect(renderer).toContain('__NUXT_DATA__')
    expect(renderer).not.toContain('.replace(/\\?.*$/')
  })

  it('does not ship route rule readings in a vite-server build without rules they adjust', async () => {
    const server = await readServerBundle(join(rootDir, '.output-vite-server/server'))

    expect(server).toContain('routePathReadings')
    expect(server).not.toContain('withoutSharedCaching')
    expect(server).not.toContain('private, no-store')
  })

  it('default server bundle size', async () => {
    const serverDir = join(rootDir, '.output/server')

    const serverStats = await analyzeSizes(['**/*.mjs', '!node_modules'], serverDir, rootDir)
    expect.soft(roundToKilobytes(serverStats.totalBytes)).toMatchInlineSnapshot(`"321k"`)

    const modules = await analyzeSizes(['node_modules/**/*'], serverDir, rootDir)
    expect.soft(roundToKilobytes(modules.totalBytes)).toMatchInlineSnapshot(`"374k"`)

    const packages = modules.files
      .filter(m => m.endsWith('package.json'))
      .map(m => m.replace('/package.json', '').replace('node_modules/', ''))
      .sort()
    expect(packages).toMatchInlineSnapshot(`
      [
        "@vue/reactivity",
        "@vue/runtime-core",
        "@vue/runtime-dom",
        "@vue/server-renderer",
        "@vue/shared",
        "devalue",
        "hookable",
        "nostics",
        "ufo",
        "unhead",
        "vue",
        "vue-bundle-renderer",
      ]
    `)
  })

  it('emits vue packages that only import the bundled vue chunk', async () => {
    const serverDir = join(rootDir, '.output/server')
    const imports = new Set<string>()
    for (const file of await glob(['node_modules/{vue,@vue/*}/*.mjs'], { cwd: serverDir })) {
      const code = await fsp.readFile(join(serverDir, file), 'utf8')
      expect(code).not.toMatch(/globalThis\._importMeta_\s*=\s*\{/)
      for (const [, id] of code.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
        imports.add(id!.startsWith('.') ? relative(serverDir, resolve(serverDir, dirname(file), id!)) : id!)
      }
    }
    expect([...imports].sort()).toMatchInlineSnapshot(`
      [
        "chunks/_/vue-packages/@vue/reactivity/index.mjs",
        "chunks/_/vue-packages/@vue/runtime-core/index.mjs",
        "chunks/_/vue-packages/@vue/runtime-dom/index.mjs",
        "chunks/_/vue-packages/@vue/server-renderer/index.mjs",
        "chunks/_/vue-packages/@vue/shared/index.mjs",
        "chunks/_/vue-packages/vue/index.mjs",
        "chunks/_/vue-packages/vue/jsx-dev-runtime.mjs",
        "chunks/_/vue-packages/vue/jsx-runtime.mjs",
        "chunks/_/vue-packages/vue/server-renderer.mjs",
      ]
    `)
  })

  it('default server bundle size (inlined vue modules)', async () => {
    const serverDir = join(rootDir, '.output-inline/server')

    const serverStats = await analyzeSizes(['**/*.mjs', '!node_modules'], serverDir, rootDir)
    expect.soft(roundToKilobytes(serverStats.totalBytes)).toMatchInlineSnapshot(`"246k"`)

    const modules = await analyzeSizes(['node_modules/**/*'], serverDir, rootDir)
    expect.soft(roundToKilobytes(modules.totalBytes)).toMatchInlineSnapshot(`"319k"`)

    const packages = modules.files
      .filter(m => m.endsWith('package.json'))
      .map(m => m.replace('/package.json', '').replace('node_modules/', ''))
      .sort()
    expect(packages).toMatchInlineSnapshot(`
      [
        "devalue",
        "hookable",
        "nostics",
        "unhead",
      ]
    `)
  })

  it('does not ship the entry import map in the server bundle when the entry chunk is not hashed', async () => {
    const server = (await Promise.all(
      (await glob(['**/*.mjs'], { cwd: join(rootDir, '.output/server') }))
        .map(file => fsp.readFile(join(rootDir, '.output/server', file), 'utf8')),
    )).join('\n')

    expect(server).not.toContain('"#entry"')
  })

  it('default server bundle size (pages)', async () => {
    const serverDir = join(pagesRootDir, '.output/server')

    const serverStats = await analyzeSizes(['**/*.mjs', '!node_modules'], serverDir, pagesRootDir)
    expect.soft(roundToKilobytes(serverStats.totalBytes)).toMatchInlineSnapshot(`"348k"`)

    const modules = await analyzeSizes(['node_modules/**/*'], serverDir, pagesRootDir)
    expect.soft(roundToKilobytes(modules.totalBytes)).toMatchInlineSnapshot(`"507k"`)

    const packages = modules.files
      .filter(m => m.endsWith('package.json'))
      .map(m => m.replace('/package.json', '').replace('node_modules/', ''))
      .sort()
    expect(packages).toMatchInlineSnapshot(`
      [
        "@vue/devtools-api",
        "@vue/reactivity",
        "@vue/runtime-core",
        "@vue/runtime-dom",
        "@vue/server-renderer",
        "@vue/shared",
        "devalue",
        "hookable",
        "nostics",
        "ufo",
        "unhead",
        "vue",
        "vue-bundle-renderer",
        "vue-router",
      ]
    `)
  })

  it('splits page components by the environment they can render in', async () => {
    const server = (await Promise.all(
      (await glob(['**/*.mjs'], { cwd: join(pagesRootDir, '.output/server') }))
        .map(file => fsp.readFile(join(pagesRootDir, '.output/server', file), 'utf8')),
    )).join('\n')
    const client = (await Promise.all(
      (await glob(['**/*.js'], { cwd: join(pagesRootDir, '.output/public') }))
        .map(file => fsp.readFile(join(pagesRootDir, '.output/public', file), 'utf8')),
    )).join('\n')

    expect(server).not.toContain('Client-only page')
    expect(client).toContain('Client-only page')

    expect(server).toContain('Server-only page')
    expect(client).not.toContain('Server-only page')
  })
})

describe.skipIf(process.env.SKIP_BUNDLE_SIZE === 'true' || process.env.ECOSYSTEM_CI)('minimal nuxt application without head usage', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/minimal-no-head', import.meta.url))

  beforeAll(async () => {
    await exec('pnpm', ['nuxt', 'build', rootDir])
  }, 120 * 1000)

  it('loads unhead with the default error pages instead of the client entry', async () => {
    const clientDir = join(rootDir, '.output/public')
    const chunks = new Map(await Promise.all(
      (await glob(['**/*.js'], { cwd: clientDir }))
        .map(async file => [file, await fsp.readFile(join(clientDir, file), 'utf8')] as const),
    ))

    // the entry and every chunk it imports statically are loaded before an error page can render
    const entries = [...chunks.keys()].filter(file => /(?:^|\/)entry\.js$/.test(file))
    expect(entries).not.toHaveLength(0)

    const eager = new Set<string>()
    const queue = [...entries]
    while (queue.length) {
      const file = queue.pop()!
      if (eager.has(file)) { continue }
      eager.add(file)
      for (const [, source] of chunks.get(file)!.matchAll(/\b(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) {
        queue.push(join(dirname(file), source!))
      }
    }

    const eagerlyLoadedWithHead = [...eager].filter(file => chunks.get(file)!.includes('tags:afterResolve'))
    const lazilyLoadedWithHead = [...chunks.keys()].filter(file => !eager.has(file) && chunks.get(file)!.includes('tags:afterResolve'))

    expect(eagerlyLoadedWithHead).toEqual([])
    expect(lazilyLoadedWithHead).not.toHaveLength(0)

    const server = (await Promise.all(
      (await glob(['**/*.mjs'], { cwd: join(rootDir, '.output/server') }))
        .map(file => fsp.readFile(join(rootDir, '.output/server', file), 'utf8')),
    )).join('\n')
    expect(server).toContain('tags:afterResolve')
  })
})

describe.skipIf(process.env.SKIP_BUNDLE_SIZE === 'true' || process.env.ECOSYSTEM_CI)('noScripts route rules', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/no-scripts', import.meta.url))

  beforeAll(async () => {
    await exec('pnpm', ['nuxt', 'build', rootDir])
  }, 120 * 1000)

  it('drops components of noScripts pages from the client bundle', async () => {
    const dir = join(rootDir, '.output/public')
    const bundle = (await Promise.all(
      (await glob(['**/*.js'], { cwd: dir })).map(file => fsp.readFile(join(dir, file), 'utf8')),
    )).join('\n')

    // a flat and a dynamic-param page, both covered by a `noScripts` rule, are
    // replaced by the reload stub, so their component markers never ship
    expect(bundle).not.toContain('no-scripts-page')
    expect(bundle).not.toContain('product-page')

    // a nested child route (relative path resolved against its parent), and the
    // parent shell it renders inside
    expect(bundle).not.toContain('dashstatsheading')
    expect(bundle).not.toContain('dash-page')

    // the default and named views of a `noScripts` route are both stubbed
    expect(bundle).not.toContain('report-default')
    expect(bundle).not.toContain('report-aux')

    // a page whose canonical path is `noScripts` but which has a scripted alias
    // keeps its component so the alias can still render client-side
    expect(bundle).toContain('aliased-page')
  })
})

describe.skipIf(process.env.SKIP_BUNDLE_SIZE === 'true' || process.env.ECOSYSTEM_CI)('server path fallback', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/server-path-fallback', import.meta.url))
  let enabled: string
  let disabled: string

  beforeAll(async () => {
    await Promise.all([
      exec('pnpm', ['nuxt', 'build', rootDir]),
      exec('pnpm', ['nuxt', 'build', rootDir, '--envName', 'fallback-disabled']),
    ])
    enabled = await readClientBundle(join(rootDir, '.output/public'))
    disabled = await readClientBundle(join(rootDir, '.output-fallback-disabled/public'))
  }, 240 * 1000)

  it('ships the fallback when enabled', () => {
    // the `noScripts` document load, plus this one
    expect(enabled.match(/location\.assign/g)).toHaveLength(2)
  })

  it('ships nothing when disabled', () => {
    expect(disabled.match(/location\.assign/g)).toHaveLength(1)
  })

  it('does not ship `defineAsyncComponent` with the default error page', () => {
    expect(enabled).not.toContain('Async component timed out')
  })
})

describe.skipIf(process.env.SKIP_BUNDLE_SIZE === 'true' || process.env.ECOSYSTEM_CI)('ssr: false route rules', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/spa-only', import.meta.url))

  beforeAll(async () => {
    await exec('pnpm', ['nuxt', 'build', rootDir])
  }, 120 * 1000)

  it('drops components of client-only pages from the server bundle', async () => {
    const dir = join(rootDir, '.output/server')
    const bundle = (await Promise.all(
      (await glob(['**/*.mjs'], { cwd: dir })).map(file => fsp.readFile(join(dir, file), 'utf8')),
    )).join('\n')

    // a flat page, a dynamic-param page, an inline `defineRouteRules` page and a
    // nested child, all inside a client-only region
    expect(bundle).not.toContain('admin-index-page')
    expect(bundle).not.toContain('product-page')
    expect(bundle).not.toContain('inline-page')
    expect(bundle).not.toContain('parent-nested-page')

    // the default and named views of a client-only route are both stubbed
    expect(bundle).not.toContain('report-default')
    expect(bundle).not.toContain('report-aux')

    // a more specific `ssr: true` rule, and a child escaping its parent's region
    // via an absolute path, each keep their own page and the parent shell
    expect(bundle).toContain('admin-ssr-page')
    expect(bundle).toContain('admin-shell')
    expect(bundle).toContain('escaped-page')
    expect(bundle).toContain('parent-shell')

    // a client-only canonical path with a server-rendered alias
    expect(bundle).toContain('aliased-page')

    expect(bundle).toContain('index-page')
  })

  it('keeps client-only page code in the client bundle', async () => {
    const dir = join(rootDir, '.output/public')
    const bundle = (await Promise.all(
      (await glob(['**/*.js'], { cwd: dir })).map(file => fsp.readFile(join(dir, file), 'utf8')),
    )).join('\n')

    expect(bundle).toContain('admin-index-page')
    expect(bundle).toContain('product-page')
    expect(bundle).toContain('inline-page')
  })
})

async function analyzeSizes (pattern: string[], rootDir: string, projectDir: string) {
  const files: string[] = await glob(pattern, { cwd: rootDir })
  const stripPatterns = getStripPatterns(projectDir)
  let totalBytes = 0
  for (const file of files) {
    const path = join(rootDir, file)
    const isSymlink = (await fsp.lstat(path).catch(() => null))?.isSymbolicLink()

    if (!isSymlink) {
      const contents = await fsp.readFile(path, 'utf8')
      let normalized = contents
      for (const pattern of stripPatterns) {
        normalized = normalized.replaceAll(pattern, '')
      }
      totalBytes += Buffer.byteLength(normalized)
    }
  }
  return { files, totalBytes }
}

// Strip strings that vary by host or by build invocation but don't represent real bundle
// content, so the byte count is stable across machines and consecutive builds.
//
// 1. `projectDir`: leaks into rolldown-generated identifier names. Rolldown turns a virtual
//    module's absolute path into a JS identifier as
//    `encodeURIComponent(path).replace(/\W/g, '_')`, so the raw, URL-encoded, and mangled
//    forms can all appear in the emitted server bundle.
//
// 2. `node_modules/.cache/nuxt/`: `@nuxt/kit` config loader flips `buildDir` from
//    `<rootDir>/.nuxt` to `<rootDir>/node_modules/.cache/nuxt/.nuxt` when `.nuxt/` already
//    exists at config-load time (the production-build-after-prior-build case), so the same
//    fixture produces different bytes on first build vs second build on the same machine.
//    The prefix shows up both in `//#region` chunk comments and inside mangled virtual-
//    module identifiers.
function getStripPatterns (projectDir: string) {
  return [
    ...allForms(projectDir),
    ...allForms('node_modules/.cache/nuxt/'),
  ]
}

function allForms (value: string) {
  const encoded = encodeURIComponent(value)
  return [value, encoded, encoded.replace(/\W/g, '_')]
}

function roundToKilobytes (bytes: number) {
  return (bytes / 1024).toFixed(bytes > (100 * 1024) ? 0 : 1) + 'k'
}

async function readClientBundle (dir: string) {
  const files = await glob(['**/*.js'], { cwd: dir })
  const contents = await Promise.all(files.map(file => fsp.readFile(join(dir, file), 'utf8')))
  return contents.join('\n')
}

async function readServerBundle (dir: string) {
  const files = await glob(['**/*.mjs', '!node_modules'], { cwd: dir })
  const contents = await Promise.all(files.map(file => fsp.readFile(join(dir, file), 'utf8')))
  return contents.join('\n')
}
