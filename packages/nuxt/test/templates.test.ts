import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { join, relative, resolve } from 'pathe'
import ts from 'typescript'

// `templates.ts` re-imports `./app.ts`, which reads `defaultTemplates.*` at
// module init. Pulling `app.ts` in first lets that cycle resolve the same way
// it does in production; otherwise the test would see partially-initialised
// exports and crash before any assertions run.
import '../src/core/app.ts'
import { appConfigDeclarationTemplate, appConfigTemplate, dollarFetchClientTemplate, dollarFetchTemplate, inlineAppConfigTemplate, nuxtConfigTemplate, pluginsDeclaration, publicPathTemplate, schemaNodeTemplate, schemaTemplate, sharedAppConfigDeclarationTemplate } from '../src/core/templates.ts'
import { hintPrerenderedLinksEnabled } from '../src/core/utils/prerender-hints.ts'

import type { Nuxt, NuxtApp, NuxtPlugin } from 'nuxt/schema'
import type { RuntimeConfigSchemaNode } from '@nuxt/schema/internal'

// deliberately partial, as the objects that reach a template in a unit test, in
// `@nuxt/test-utils` or in devtools are: `serverBuild` is only present when a caller
// supplies it, and templates have to cope either way
function makeNuxt (overrides: Record<string, any> = {}, serverBuild?: Partial<Nuxt['serverBuild']>): Nuxt {
  return {
    options: {
      dev: false,
      appConfig: {},
      app: { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '' },
      experimental: {},
      runtimeConfig: { app: { buildId: 'build-id' } },
      ...overrides,
    },
    serverBuild,
  } as unknown as Nuxt
}

function makeApp (configs: string[] = []): NuxtApp {
  return { configs } as unknown as NuxtApp
}

describe('hintPrerenderedLinksEnabled', () => {
  it('follows the builder default unless crawlLinks is set', () => {
    expect(hintPrerenderedLinksEnabled(undefined, true)).toBe(true)
    expect(hintPrerenderedLinksEnabled(undefined, false)).toBe(false)
    expect(hintPrerenderedLinksEnabled(true, false)).toBe(true)
    expect(hintPrerenderedLinksEnabled(false, true)).toBe(false)
  })
})

describe('appConfigTemplate', () => {
  it('does not merge at runtime when there are no app config layers', async () => {
    const contents = await appConfigTemplate.getContents!({ nuxt: makeNuxt(), app: makeApp(), options: {} })

    expect(contents).not.toContain('defuFn')
    expect(contents).toContain('export default inlineConfig')
  })

  it('emits an absolute path for the `defu` import so Nitro can resolve it under strict pnpm hoist', async () => {
    const contents = await appConfigTemplate.getContents!({ nuxt: makeNuxt(), app: makeApp(['/app/app.config.ts']), options: {} })

    expect(contents).not.toMatch(/from ['"]defu['"]/)
    const match = contents.match(/import \{ defuFn \} from ["']([^"']+)["']/)
    expect(match, 'expected resolved `defuFn` import').toBeTruthy()
    const resolved = match![1]!
    expect(resolve(resolved)).toBe(resolved)
    expect(existsSync(resolved)).toBe(true)
  })
})

describe('sharedAppConfigDeclarationTemplate', () => {
  it('augments only the shared app config', async () => {
    const contents = await sharedAppConfigDeclarationTemplate.getContents!({ nuxt: makeNuxt(), app: makeApp(), options: {} })

    for (const schema of ['nuxt/schema', '@nuxt/schema']) {
      expect(contents).toContain(`declare module '${schema}' {\n  interface SharedAppConfig extends`)
    }
    expect(contents).not.toContain('interface AppConfig extends')
  })

  describe.each([
    ['preserve module settings', { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler }],
    ['nodenext module settings', { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext }],
    ['no strict null checks', { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler, strictNullChecks: false, noImplicitAny: false }],
    ['exact optional property types', { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler, exactOptionalPropertyTypes: true }],
  ])('with %s', (_name, moduleOptions) => {
    it('compiles with `skipLibCheck: false` and types the inline app config as TypeScript infers it', async () => {
      const appConfig = {
        time: 1,
        sha: 'abc',
        enabled: true,
        empty: null,
        none: [],
        list: [1, 2],
        mixed: [1, 'a'],
        items: [{ id: 'a' }, { id: 'b' }],
        varying: [{ id: 'a' }, { id: 'b', icon: 'star' }],
        rows: [[1], []],
        nested: { deep: { value: 'x' }, blank: {} },
        grouped: [{ shared: { a: 1 } }, { shared: { b: 2 } }],
      }
      const context = { nuxt: makeNuxt({ appConfig } as Partial<Nuxt['options']>), app: makeApp(), options: {} }
      const contents = await sharedAppConfigDeclarationTemplate.getContents!(context)
      const inlineAppConfig = await inlineAppConfigTemplate.getContents!(context)

      const virtualDir = resolve(import.meta.dirname, '__shared-app-config-template__')
      const declarationPath = resolve(virtualDir, 'shared-app.config.d.ts')
      const usagePath = resolve(virtualDir, 'usage.ts')
      const files = new Map<string, string>([
        [declarationPath, contents],
        [resolve(virtualDir, 'inline-app-config.json'), inlineAppConfig],
        [resolve(virtualDir, 'package.json'), JSON.stringify({ type: 'module' })],
        [usagePath, `/// <reference path="./shared-app.config.d.ts" />
import type { SharedAppConfig } from 'nuxt/schema'

const inlineConfig = ${JSON.stringify(appConfig)}
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
export const equal: Equal<Pick<SharedAppConfig, keyof typeof inlineConfig>, typeof inlineConfig> = true
`],
      ])

      const compilerOptions: ts.CompilerOptions = {
        allowImportingTsExtensions: true,
        noEmit: true,
        resolveJsonModule: true,
        skipLibCheck: false,
        strict: true,
        types: [],
        ...moduleOptions,
        paths: {
          '@nuxt/schema': [resolve(import.meta.dirname, '../../schema/src/index.ts')],
          'nuxt/schema': [resolve(import.meta.dirname, '../schema.d.ts')],
        },
      }
      const host = ts.createCompilerHost(compilerOptions)
      const getSourceFile = host.getSourceFile.bind(host)
      const fileExists = host.fileExists.bind(host)
      const readFile = host.readFile.bind(host)
      const directoryExists = host.directoryExists!.bind(host)
      host.getSourceFile = (fileName, languageVersion) => {
        const content = files.get(resolve(fileName))
        return content !== undefined ? ts.createSourceFile(fileName, content, languageVersion) : getSourceFile(fileName, languageVersion)
      }
      host.fileExists = fileName => files.has(resolve(fileName)) || fileExists(fileName)
      host.readFile = fileName => files.get(resolve(fileName)) ?? readFile(fileName)
      host.directoryExists = directoryName => resolve(directoryName) === virtualDir || directoryExists(directoryName)

      const program = ts.createProgram([declarationPath, usagePath], compilerOptions, host)
      const diagnostics = [
        ...ts.getPreEmitDiagnostics(program, program.getSourceFile(declarationPath)),
        ...ts.getPreEmitDiagnostics(program, program.getSourceFile(usagePath)),
      ].map((d) => {
        const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
        if (!d.file || d.start === undefined) {
          return message
        }
        const { line, character } = ts.getLineAndCharacterOfPosition(d.file, d.start)
        return `${relative(virtualDir, d.file.fileName)}:${line + 1}:${character + 1} ${message}`
      })

      expect(diagnostics).toEqual([])
    })
  })
})

describe.each([
  ['appConfigDeclarationTemplate', appConfigDeclarationTemplate],
  ['sharedAppConfigDeclarationTemplate', sharedAppConfigDeclarationTemplate],
])('%s', (_name, template) => {
  const render = (appConfig: Record<string, unknown>) => template.getContents!({ nuxt: makeNuxt({ appConfig } as Partial<Nuxt['options']>), app: makeApp(), options: {} })

  it('types the inline app config from the json template rather than inlining it', async () => {
    const contents = await render({ time: 1, sha: 'abc', list: [1, 'a'] })

    expect(contents).toContain(`typeof import('./inline-app-config.json', { with: { type: 'json' } })`)
    expect(contents).not.toContain('abc')
  })
})

describe('inlineAppConfigTemplate', () => {
  const render = (appConfig: Record<string, unknown>) => inlineAppConfigTemplate.getContents!({ nuxt: makeNuxt({ appConfig } as Partial<Nuxt['options']>), app: makeApp(), options: {} })

  it('does not change when only inline app config values change', async () => {
    const first = await render({ time: 1, sha: 'abc', enabled: true, empty: null, list: [1, 2], items: [{ id: 'a' }, { id: 'b' }] })
    const second = await render({ time: 2, sha: 'def', enabled: false, empty: null, list: [3], items: [{ id: 'c' }] })
    expect(second).toBe(first)
    expect(first).not.toContain('abc')
  })

  it('changes when the shape of the inline app config changes', async () => {
    const first = await render({ time: 1, list: [1] })
    expect(await render({ time: '1', list: [1] })).not.toBe(first)
    expect(await render({ time: 1, list: [1, 'a'] })).not.toBe(first)
    expect(await render({ time: 1, list: [1], extra: true })).not.toBe(first)
  })
})

describe('publicPathTemplate', () => {
  it('falls back to the host nitro major\'s runtime-config specifier when no server build is declared', async () => {
    const v3 = await publicPathTemplate.getContents!({ nuxt: makeNuxt({ _nitroMajor: 3 }), app: makeApp(), options: {} })
    expect(v3).toMatch(/import \{ useRuntimeConfig \} from ['"]nitro\/runtime-config['"]/)

    const v2 = await publicPathTemplate.getContents!({ nuxt: makeNuxt({ _nitroMajor: 2 }), app: makeApp(), options: {} })
    expect(v2).toMatch(/import \{ useRuntimeConfig \} from ['"]nitropack\/runtime['"]/)
  })

  it('imports `useRuntimeConfig` from the specifier the server builder provides', async () => {
    const contents = await publicPathTemplate.getContents!({
      nuxt: makeNuxt({}, { runtime: { fetch: '/runtime/fetch.mjs', runtimeConfig: '/runtime/config.mjs' } }),
      app: makeApp(),
      options: {},
    })

    expect(contents).toMatch(/import \{ useRuntimeConfig \} from "\/runtime\/config\.mjs"/)
  })

  it('omits the runtime-config import entirely in dev mode', async () => {
    const contents = await publicPathTemplate.getContents!({ nuxt: makeNuxt({ dev: true }), app: makeApp(), options: {} })

    expect(contents).not.toMatch(/import \{ useRuntimeConfig \}/)
    expect(contents).toMatch(/getAppConfig = \(\) => \(/)
  })

  it('builds server asset urls from the runtime base and CDN urls', async () => {
    const { joinRelativeURL } = await import('ufo')
    const contents = await publicPathTemplate.getContents!({ nuxt: makeNuxt({ experimental: { runtimeBaseURL: true } }), app: makeApp(), options: {} })
    const source = contents
      .replace(/^import .*$/gm, '')
      .replace(/\bexport /g, '')
      .replace(/import\.meta\.(server|client)/g, (_, env) => String(env === 'server'))
    vi.stubGlobal('__TEST_SERVER__', true)
    onTestFinished(() => { vi.unstubAllGlobals() })
    let app = { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '' }
    const join = vi.fn(joinRelativeURL)
    const buildAssetsURL = new Function('joinRelativeURL', 'useRuntimeConfig', `${source}\nreturn buildAssetsURL`)(join, () => ({ app })) as (...path: string[]) => string

    expect(buildAssetsURL('entry.js')).toBe('/_nuxt/entry.js')
    expect(buildAssetsURL('entry.js')).toBe('/_nuxt/entry.js')
    expect(join).toHaveBeenCalledTimes(1)
    app = { ...app, baseURL: '/base/' }
    expect(buildAssetsURL('entry.js')).toBe('/base/_nuxt/entry.js')
    app = { ...app, cdnURL: 'https://cdn.example.com/' }
    expect(buildAssetsURL('entry.js')).toBe('https://cdn.example.com/_nuxt/entry.js')
    app = { ...app, buildAssetsDir: '/assets/' }
    expect(buildAssetsURL('entry.js')).toBe('https://cdn.example.com/_nuxt/entry.js')
    expect(buildAssetsURL('chunks', 'entry.js')).toBe('https://cdn.example.com/_nuxt/chunks/entry.js')
    expect(buildAssetsURL()).toBe('https://cdn.example.com/_nuxt/')
  })

  it('inlines the base URL when the app is built without `experimental.runtimeBaseURL`', async () => {
    const { joinRelativeURL } = await import('ufo')
    const contents = await publicPathTemplate.getContents!({ nuxt: makeNuxt({ app: { baseURL: '/base/', buildAssetsDir: '/_nuxt/', cdnURL: '' } }), app: makeApp(), options: {} })
    const source = contents
      .replace(/^import .*$/gm, '')
      .replace(/\bexport /g, '')
      .replace(/import\.meta\.(server|client)/g, (_, env) => String(env === 'server'))
    vi.stubGlobal('__TEST_SERVER__', true)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const app = { baseURL: '/other/', buildAssetsDir: '/_nuxt/', cdnURL: '' }
    const evalSource = (name: string) => new Function('joinRelativeURL', 'useRuntimeConfig', `${source}\nreturn ${name}`)(joinRelativeURL, () => ({ app }))
    const baseURL = evalSource('baseURL') as () => string
    const publicAssetsURL = evalSource('publicAssetsURL') as (...path: string[]) => string

    expect(source).toContain('const APP_BASE_URL = "/base/"')
    expect(baseURL()).toBe('/base/')
    expect(publicAssetsURL('img.png')).toBe('/base/img.png')
  })
})

describe('dollarFetchTemplate', () => {
  it('backs `$fetch` with the `fetch` the server builder provides', async () => {
    const contents = await dollarFetchTemplate.getContents!({
      nuxt: makeNuxt({}, { runtime: { fetch: '/runtime/fetch.mjs', runtimeConfig: '/runtime/config.mjs' } }),
      app: makeApp(),
      options: {},
    })

    expect(contents).toMatch(/import \{ fetch \} from "\/runtime\/fetch\.mjs"/)
    expect(contents).toMatch(/import \{ createFetch \} from "\/[^"]*ofetch[^"]*"/)
    expect(contents).toMatch(/createFetch\(\{\s*fetch\s*\}/)
  })

  it('falls back to `ofetch` when the server runtime declares no `fetch` module', async () => {
    const contents = await dollarFetchTemplate.getContents!({
      nuxt: makeNuxt({}, { runtime: { runtimeConfig: 'nitropack/runtime' } }),
      app: makeApp(),
      options: {},
    })

    expect(contents).not.toMatch(/import \{ fetch \}/)
    expect(contents).not.toMatch(/createFetch/)
    expect(contents).toMatch(/import \{ \$fetch as _\$fetch \} from "\/[^"]*ofetch[^"]*"/)
    expect(contents).toMatch(/globalThis\.\$fetch = _\$fetch\.create\(/)
  })

  it.each([
    ['build-time baseURL', { app: { baseURL: '/prefix/', buildAssetsDir: '/_nuxt/', cdnURL: '' } }],
    ['runtime baseURL', { experimental: { runtimeBaseURL: true } }],
  ])('leaves absolute URLs unprefixed and prefixes near-miss paths with %s', async (_label, overrides) => {
    const { createFetch } = await import('ofetch')
    const contents = await dollarFetchTemplate.getContents!({
      nuxt: makeNuxt(overrides, { runtime: { fetch: '/runtime/fetch.mjs', runtimeConfig: '/runtime/config.mjs' } }),
      app: makeApp(),
      options: {},
    })
    const source = contents
      .replace(/^import .*$/gm, '')
      .replace(/\bexport /g, '')

    const requests: Array<{ input: unknown, context?: unknown }> = []
    const fetch = (input: unknown, _init?: unknown, context?: unknown) => {
      requests.push({ input, context })
      return Promise.resolve(Response.json({}))
    }
    const previous = Object.getOwnPropertyDescriptor(globalThis, '$fetch')
    delete (globalThis as { $fetch?: unknown }).$fetch
    onTestFinished(() => {
      delete (globalThis as { $fetch?: unknown }).$fetch
      if (previous) {
        Object.defineProperty(globalThis, '$fetch', previous)
      }
    })

    const $fetch = new Function('createFetch', 'baseURL', 'fetch', `${source}\nreturn $fetch`)(createFetch, () => '/prefix/', fetch) as typeof globalThis.$fetch

    await $fetch('https://example.com/x')
    await $fetch('//example.com/x')
    await $fetch('/\\example.com/x')
    await $fetch('/prefixed/x')
    await $fetch('/prefix/x')
    await $fetch('/prefix#hash')
    await $fetch('/api/x')
    await $fetch('/api/x', { baseURL: '/other/' })
    await $fetch('/api/x', { baseURL: '' })

    expect(requests.map(r => r.input)).toEqual([
      'https://example.com/x',
      '//example.com/x',
      '/\\example.com/x',
      '/prefix/prefixed/x',
      '/prefix/x',
      '/prefix#hash',
      '/prefix/api/x',
      '/other/api/x',
      '/api/x',
    ])

    requests.length = 0
    const base = $fetch as unknown as { create: (defaults: object, options: object) => typeof globalThis.$fetch, native: (...args: unknown[]) => Promise<Response> }
    const requestFetch = base.create({}, { fetch: (request: unknown, options: unknown) => base.native(request, options, { marker: 'forwarded' }) })
    await requestFetch('https://example.com/x')
    await requestFetch('/prefixed/x')

    expect(requests).toEqual([
      { input: 'https://example.com/x', context: { marker: 'forwarded' } },
      { input: '/prefix/prefixed/x', context: { marker: 'forwarded' } },
    ])
  })

  it('leaves absolute URLs unprefixed and prefixes near-miss paths in the fallback branch', async () => {
    const { createFetch } = await import('ofetch')
    const contents = await dollarFetchTemplate.getContents!({
      nuxt: makeNuxt({ app: { baseURL: '/prefix/', buildAssetsDir: '/_nuxt/', cdnURL: '' } }, { runtime: { runtimeConfig: 'nitropack/runtime' } }),
      app: makeApp(),
      options: {},
    })
    const source = contents
      .replace(/^import .*$/gm, '')
      .replace(/\bexport /g, '')

    const requests: unknown[] = []
    const _$fetch = createFetch({
      fetch: ((input: unknown) => {
        requests.push(input)
        return Promise.resolve(Response.json({}))
      }) as typeof globalThis.fetch,
    })
    const previous = Object.getOwnPropertyDescriptor(globalThis, '$fetch')
    delete (globalThis as { $fetch?: unknown }).$fetch
    onTestFinished(() => {
      delete (globalThis as { $fetch?: unknown }).$fetch
      if (previous) {
        Object.defineProperty(globalThis, '$fetch', previous)
      }
    })

    const $fetch = new Function('_$fetch', 'baseURL', `${source}\nreturn $fetch`)(_$fetch, () => '/prefix/') as typeof globalThis.$fetch

    await $fetch('https://example.com/x')
    await $fetch('//example.com/x')
    await $fetch('/prefixed/x')
    await $fetch('/prefix/x')
    await $fetch('/prefix#hash')
    await $fetch('/api/x', { baseURL: '' })

    expect(requests).toEqual([
      'https://example.com/x',
      '//example.com/x',
      '/prefix/prefixed/x',
      '/prefix/x',
      '/prefix#hash',
      '/api/x',
    ])
  })
})

describe('dollarFetchClientTemplate', () => {
  it('leaves absolute URLs unprefixed and prefixes near-miss paths when `baseURL` is set', async () => {
    const { createFetch } = await import('ofetch')
    const contents = await dollarFetchClientTemplate.getContents!({
      nuxt: makeNuxt({ app: { baseURL: '/prefix/', buildAssetsDir: '/_nuxt/', cdnURL: '' } }),
      app: makeApp(),
      options: {},
    })
    const source = contents
      .replace(/^import .*$/gm, '')
      .replace(/\bexport /g, '')
      .replace(/import\.meta\.test/g, 'false')

    const requests: unknown[] = []
    const _$fetch = createFetch({
      fetch: ((input: unknown) => {
        requests.push(input)
        return Promise.resolve(Response.json({}))
      }) as typeof globalThis.fetch,
    })

    const $fetch = new Function('_$fetch', 'baseURL', `${source}\nreturn $fetch`)(_$fetch, () => '/prefix/') as typeof globalThis.$fetch

    await $fetch('https://example.com/x')
    await $fetch('//example.com/x')
    await $fetch('/prefixed/x')
    await $fetch('/prefix/x')
    await $fetch('/prefix#hash')
    await $fetch('/api/x', { baseURL: '' })

    expect(requests).toEqual([
      'https://example.com/x',
      '//example.com/x',
      '/prefix/prefixed/x',
      '/prefix/x',
      '/prefix#hash',
      '/api/x',
    ])
  })
})

describe('schemaTemplate', () => {
  it('emits valid declarations for a public runtime config schema that is a union', async () => {
    const node: RuntimeConfigSchemaNode = { o: [{ p: { mode: { e: ['preview'] } } }, { p: { mode: { e: ['production'] } } }] }
    const runtimeConfig = { apiKey: '', public: { mode: 'preview' } }
    const contents = await schemaTemplate.getContents!({
      nuxt: makeNuxt({ runtimeConfig, _runtimeConfigSchemas: [{ path: ['public'], node, required: false }] } as unknown as Partial<Nuxt['options']>),
      app: makeApp(),
      options: {},
    })
    expect(ts.transpileModule(contents, { reportDiagnostics: true }).diagnostics).toEqual([])
    expect(contents).toContain('interface SharedRuntimeConfig {\n  apiKey: string,\n}')
  })
})

describe('schemaNodeTemplate', () => {
  it('leaves the resolved type of `devtools` and `telemetry` to `NuxtOptions`', async () => {
    const _installedModules = ['devtools', 'telemetry', 'myModule'].map(configKey => ({ meta: { name: `@nuxt/${configKey}`, configKey } }))
    const contents = await schemaNodeTemplate.getContents!({
      nuxt: makeNuxt({ rootDir: '/project', buildDir: '/project/.nuxt', extensions: ['.ts'], _installedModules } as unknown as Partial<Nuxt['options']>),
      app: makeApp(),
      options: {},
    })
    const block = (name: string) => contents.match(new RegExp(`interface ${name} \\{([^]*?)\n  \\}`))![1]

    expect(block('NuxtOptions')).not.toContain('["devtools"]')
    expect(block('NuxtOptions')).not.toContain('["telemetry"]')
    expect(block('NuxtOptions')).toContain('["myModule"]: ')
    expect(block('NuxtConfig')).toContain('["devtools"]?: ')
    expect(block('NuxtConfig')).toContain('["telemetry"]?: ')
  })

  it('imports a module that only resolves from a layer by a path relative to the types directory', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-layer-module-'))
    onTestFinished(() => rm(rootDir, { recursive: true, force: true }))

    const layerModDir = join(rootDir, 'layers/base/node_modules/layer-only')
    await mkdir(join(layerModDir, 'dist'), { recursive: true })
    await writeFile(join(layerModDir, 'package.json'), JSON.stringify({ name: 'layer-only', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } }))
    await writeFile(join(layerModDir, 'dist/module.mjs'), 'export default {}')
    await writeFile(join(layerModDir, 'dist/module.d.mts'), `import type { NuxtModule } from '@nuxt/schema'
export interface Options { classSuffix: string }
declare const mod: NuxtModule<Options, Options, false>
export default mod
`)

    const legacyModDir = join(rootDir, 'layers/base/node_modules/legacy-only')
    await mkdir(join(legacyModDir, 'dist'), { recursive: true })
    await mkdir(join(legacyModDir, 'types'), { recursive: true })
    await writeFile(join(legacyModDir, 'package.json'), JSON.stringify({ name: 'legacy-only', main: './dist/module.mjs', types: './types/index.d.ts' }))
    await writeFile(join(legacyModDir, 'dist/module.mjs'), 'export default {}')
    await writeFile(join(legacyModDir, 'types/index.d.ts'), `import type { NuxtModule } from '@nuxt/schema'
export interface LegacyOptions { enabled: boolean }
declare const mod: NuxtModule<LegacyOptions, LegacyOptions, false>
export default mod
`)

    const subpathModDir = join(rootDir, 'layers/base/node_modules/subpath-only')
    await mkdir(join(subpathModDir, 'dist'), { recursive: true })
    await writeFile(join(subpathModDir, 'package.json'), JSON.stringify({ name: 'subpath-only', type: 'module', exports: { './nuxt': { import: './dist/nuxt.mjs', types: './dist/nuxt.d.mts' } } }))
    await writeFile(join(subpathModDir, 'dist/nuxt.mjs'), 'export default {}')
    await writeFile(join(subpathModDir, 'dist/nuxt.d.mts'), `import type { NuxtModule } from '@nuxt/schema'
export interface SubpathOptions { prefix: string }
declare const mod: NuxtModule<SubpathOptions, SubpathOptions, false>
export default mod
`)

    const linkedSourceDir = join(rootDir, 'packages/linked-only')
    await mkdir(join(linkedSourceDir, 'dist'), { recursive: true })
    await writeFile(join(linkedSourceDir, 'package.json'), JSON.stringify({ name: 'linked-only', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } }))
    await writeFile(join(linkedSourceDir, 'dist/module.mjs'), 'export default {}')
    await writeFile(join(linkedSourceDir, 'dist/module.d.mts'), `import type { NuxtModule } from '@nuxt/schema'
export interface LinkedOptions { count: number }
declare const mod: NuxtModule<LinkedOptions, LinkedOptions, false>
export default mod
`)
    await symlink(linkedSourceDir, join(rootDir, 'layers/base/node_modules/linked-only'), 'junction')

    await mkdir(join(rootDir, 'node_modules/root-module'), { recursive: true })
    await writeFile(join(rootDir, 'node_modules/root-module/package.json'), JSON.stringify({ name: 'root-module', type: 'module', exports: { '.': { types: './index.d.ts', import: './index.js' } } }))
    await writeFile(join(rootDir, 'node_modules/root-module/index.js'), 'export default {}')
    await writeFile(join(rootDir, 'node_modules/root-module/index.d.ts'), `import type { NuxtModule } from '@nuxt/schema'
declare const mod: NuxtModule<{ rootFlag: boolean }, { rootFlag: boolean }, false>
export default mod
`)

    const _installedModules = [
      { meta: { name: 'layer-only', configKey: 'layerOnly' }, entryPath: 'layer-only', resolvedPath: join(layerModDir, 'dist/module.mjs') },
      { meta: { name: 'legacy-only', configKey: 'legacyOnly', rawPath: 'legacy-only' }, entryPath: 'legacy-only/dist/module.mjs', resolvedPath: join(legacyModDir, 'dist/module.mjs') },
      { meta: { name: 'subpath-only', configKey: 'subpathOnly' }, entryPath: 'subpath-only/nuxt', resolvedPath: join(subpathModDir, 'dist/nuxt.mjs') },
      { meta: { name: 'linked-only', configKey: 'linkedOnly' }, entryPath: 'linked-only', resolvedPath: join(linkedSourceDir, 'dist/module.mjs') },
      { meta: { name: 'root-module', configKey: 'rootModule' }, entryPath: 'root-module', resolvedPath: join(rootDir, 'node_modules/root-module/index.js') },
    ]
    const contents = await schemaNodeTemplate.getContents!({
      nuxt: makeNuxt({ rootDir, buildDir: join(rootDir, '.nuxt'), modulesDir: [join(rootDir, 'node_modules'), join(rootDir, 'layers/base/node_modules')], extensions: ['.ts'], _installedModules } as unknown as Partial<Nuxt['options']>),
      app: makeApp(),
      options: {},
    })
    expect(contents).toContain('typeof import("../../layers/base/node_modules/layer-only/dist/module.d.mts")')
    expect(contents).toContain('typeof import("../../layers/base/node_modules/legacy-only/types/index.d.ts")')
    expect(contents).toContain('typeof import("../../layers/base/node_modules/subpath-only/dist/nuxt.d.mts")')
    expect(contents).not.toContain('typeof import("layer-only")')
    expect(contents).not.toContain('typeof import("legacy-only/dist/module.mjs")')
    expect(contents).not.toContain('typeof import("subpath-only/nuxt")')
    expect(contents).not.toContain('typeof import("linked-only")')
    expect(contents).toContain('typeof import("root-module")')
    expect(contents).toContain('Configuration for `layer-only`')
    expect(contents).toContain('@see https://www.npmjs.com/package/layer-only')
    expect(contents).toContain('["layer-only", Exclude<NuxtConfig["layerOnly"], boolean>]')
    expect(contents).toContain('["legacy-only", Exclude<NuxtConfig["legacyOnly"], boolean>]')
    expect(contents).toContain('["subpath-only/nuxt", Exclude<NuxtConfig["subpathOnly"], boolean>]')
    expect(contents).toContain('["linked-only", Exclude<NuxtConfig["linkedOnly"], boolean>]')

    const typesDir = join(rootDir, '.nuxt/types')
    await mkdir(typesDir, { recursive: true })
    const modulesPath = join(typesDir, 'modules.d.ts')
    const usagePath = join(rootDir, 'usage.mts')
    await writeFile(modulesPath, contents)
    await writeFile(usagePath, `import type { NuxtConfig } from '@nuxt/schema'

export const valid: NuxtConfig = {
  layerOnly: { classSuffix: '-dark' },
  legacyOnly: { enabled: true },
  subpathOnly: { prefix: 'ui' },
  linkedOnly: { count: 1 },
  rootModule: { rootFlag: true },
  modules: [
    ['layer-only', { classSuffix: '-dark' }],
    ['legacy-only', { enabled: true }],
    ['subpath-only/nuxt', { prefix: 'ui' }],
    ['linked-only', { count: 1 }],
  ],
}

export const invalidLayer: NuxtConfig = {
  // @ts-expect-error
  layerOnly: { classSufix: '-dark' },
}

export const invalidTuple: Extract<NonNullable<NuxtConfig['modules']>[number], ['layer-only', any]> = [
  'layer-only',
  // @ts-expect-error
  { classSufix: '-dark' },
]

export const invalidLegacy: NuxtConfig = {
  // @ts-expect-error
  legacyOnly: { enabled: 'yes' },
}

export const invalidSubpath: NuxtConfig = {
  // @ts-expect-error
  subpathOnly: { prefix: 123 },
}

export const invalidLinked: NuxtConfig = {
  // @ts-expect-error
  linkedOnly: { count: 'one' },
}
`)

    const program = ts.createProgram([modulesPath, usagePath], {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      allowImportingTsExtensions: true,
      noEmit: true,
      strict: true,
      skipLibCheck: false,
      types: [],
      paths: {
        '@nuxt/schema': [resolve(import.meta.dirname, '../../schema/src/index.ts')],
        'nuxt/schema': [resolve(import.meta.dirname, '../schema.d.ts')],
      },
    })
    const diagnostics = [
      ...ts.getPreEmitDiagnostics(program, program.getSourceFile(modulesPath)),
      ...ts.getPreEmitDiagnostics(program, program.getSourceFile(usagePath)),
    ].map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
      if (!d.file || d.start === undefined) {
        return message
      }
      const { line, character } = ts.getLineAndCharacterOfPosition(d.file, d.start)
      return `${relative(rootDir, d.file.fileName)}:${line + 1}:${character + 1} ${message}`
    })
    expect(diagnostics).toEqual([])
  })

  it('compiles with `skipLibCheck: false` and infers options for classic and `.with()` modules', async () => {
    const _installedModules = [
      { meta: { name: 'classic-mod', configKey: 'classicMod' } },
      { meta: { name: 'with-mod', configKey: 'withMod' } },
      { meta: { name: 'fallback-mod', configKey: 'fallbackMod' } },
    ]
    const contents = await schemaNodeTemplate.getContents!({
      nuxt: makeNuxt({ rootDir: '/project', buildDir: '/project/.nuxt', extensions: ['.ts'], _installedModules } as unknown as Partial<Nuxt['options']>),
      app: makeApp(),
      options: {},
    })

    const virtualDir = resolve(import.meta.dirname, '__schema-node-template__')
    const modulesPath = resolve(virtualDir, 'modules.d.ts')
    const usagePath = resolve(virtualDir, 'usage.ts')
    const classicModPath = resolve(virtualDir, 'classic-mod.d.ts')
    const withModPath = resolve(virtualDir, 'with-mod.d.ts')
    const fallbackModPath = resolve(virtualDir, 'fallback-mod.d.ts')

    const files = new Map<string, string>([
      [modulesPath, contents],
      [classicModPath, `import type { NuxtModule } from '@nuxt/schema'
export interface ClassicOpts { debug: boolean; label: string }
declare const mod: NuxtModule<ClassicOpts, ClassicOpts, false>
export default mod
`],
      [withModPath, `import type { NuxtModule } from '@nuxt/schema'
export interface WithOpts { enabled?: boolean; count: number }
declare const mod: NuxtModule<WithOpts, { enabled: true }, true>
export default mod
`],
      [fallbackModPath, `export default { notAModule: true }\n`],
      [usagePath, `import type { NuxtConfig as AtNuxtConfig, NuxtOptions as AtNuxtOptions } from '@nuxt/schema'
import type { NuxtConfig, NuxtOptions } from 'nuxt/schema'
import type { ClassicOpts } from 'classic-mod'
import type { WithOpts } from 'with-mod'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T

export type Checks = [
  Assert<Equal<AtNuxtOptions['classicMod'], ClassicOpts | false>>,
  Assert<Equal<AtNuxtConfig['classicMod'], Partial<ClassicOpts> | false | undefined>>,
  Assert<Equal<AtNuxtOptions['withMod'], WithOpts | false>>,
  Assert<Equal<AtNuxtConfig['withMod'], Partial<WithOpts> | false | undefined>>,
  Assert<Equal<AtNuxtOptions['fallbackMod'], Record<string, any> | false>>,
  Assert<Equal<AtNuxtConfig['fallbackMod'], Record<string, any> | false | undefined>>,
  Assert<Equal<NuxtOptions['classicMod'], ClassicOpts | false>>,
  Assert<Equal<NuxtConfig['classicMod'], Partial<ClassicOpts> | false | undefined>>,
  Assert<Equal<NuxtOptions['withMod'], WithOpts | false>>,
  Assert<Equal<NuxtConfig['withMod'], Partial<WithOpts> | false | undefined>>,
  Assert<Equal<NuxtOptions['fallbackMod'], Record<string, any> | false>>,
  Assert<Equal<NuxtConfig['fallbackMod'], Record<string, any> | false | undefined>>,
]
`],
    ])

    const compilerOptions: ts.CompilerOptions = {
      module: ts.ModuleKind.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: false,
      strict: true,
      types: [],
      paths: {
        '@nuxt/schema': [resolve(import.meta.dirname, '../../schema/src/index.ts')],
        'nuxt/schema': [resolve(import.meta.dirname, '../schema.d.ts')],
        'classic-mod': [classicModPath],
        'with-mod': [withModPath],
        'fallback-mod': [fallbackModPath],
      },
    }
    const host = ts.createCompilerHost(compilerOptions)
    const getSourceFile = host.getSourceFile.bind(host)
    const fileExists = host.fileExists.bind(host)
    host.getSourceFile = (fileName, languageVersion) => {
      const content = files.get(resolve(fileName))
      return content !== undefined ? ts.createSourceFile(fileName, content, languageVersion) : getSourceFile(fileName, languageVersion)
    }
    host.fileExists = fileName => files.has(resolve(fileName)) || fileExists(fileName)

    const program = ts.createProgram([modulesPath, usagePath], compilerOptions, host)
    const diagnostics = [
      ...ts.getPreEmitDiagnostics(program, program.getSourceFile(modulesPath)),
      ...ts.getPreEmitDiagnostics(program, program.getSourceFile(usagePath)),
    ].map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
      if (!d.file || d.start === undefined) {
        return message
      }
      const { line, character } = ts.getLineAndCharacterOfPosition(d.file, d.start)
      return `${relative(virtualDir, d.file.fileName)}:${line + 1}:${character + 1} ${message}`
    })

    expect(diagnostics).toEqual([])
  })
})

describe('pluginsDeclaration', () => {
  it('leaves plugins marked `_skipTypes` out of the generated types', async () => {
    const buildDir = '/project/.nuxt'
    const plugins: NuxtPlugin[] = [
      { src: '/project/app/plugins/user.ts' },
      { src: '/nuxt/app/plugins/dev-overlay.client.ts', _skipTypes: true },
    ]
    const nuxt = {
      ...makeNuxt({ buildDir, extensions: ['.ts'] } as unknown as Partial<Nuxt['options']>),
      vfs: {
        '/project/app/plugins/user.ts': `export default defineNuxtPlugin({ name: 'user', setup () {} })`,
        '/nuxt/app/plugins/dev-overlay.client.ts': `export default defineNuxtPlugin({ name: 'nuxt:dev-overlay', setup () {} })`,
      },
    } as unknown as Nuxt
    const contents = await pluginsDeclaration.getContents!({
      nuxt,
      app: { plugins, templates: plugins.map(plugin => ({ dst: plugin.src, write: true })) } as unknown as NuxtApp,
      options: {},
    })

    expect(contents).toContain('import("../../app/plugins/user")')
    expect(contents).toContain(`'user'`)
    expect(contents).not.toContain('dev-overlay')
  })
})

describe('nuxtConfigTemplate', () => {
  const makeConfigNuxt = (overrides: Record<string, any> = {}) => makeNuxt({
    app: { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '', rootAttrs: { id: '__nuxt' }, rootTag: 'div' },
    dir: { pages: 'pages' },
    experimental: {
      componentIslands: 'auto',
      defaults: { nuxtLink: {}, useAsyncData: {}, useState: {}, navigateTo: {}, useFetch: {} },
    },
    future: {},
    nitro: {},
    prerender: { routes: [] },
    vue: {},
    ...overrides,
  })

  it('enables component islands under `auto` when only a nested server page exists', async () => {
    const nuxt = makeConfigNuxt()
    const nestedApp = {
      plugins: [],
      components: [],
      pages: [{
        name: 'parent',
        file: '/app/pages/parent.vue',
        path: '/parent',
        children: [{
          name: 'parent-child',
          mode: 'server',
          file: '/app/pages/parent/child.server.vue',
          path: 'child',
        }],
      }],
    } as unknown as NuxtApp

    const nestedContents = await nuxtConfigTemplate.getContents!({ nuxt, app: nestedApp, options: {} })
    expect(nestedContents).toContain('export const componentIslands = true')
    expect(nestedContents).toContain('export const componentIslandsActive = true')

    const plainApp = {
      plugins: [],
      components: [],
      pages: [{
        name: 'parent',
        file: '/app/pages/parent.vue',
        path: '/parent',
        children: [{
          name: 'parent-child',
          file: '/app/pages/parent/child.vue',
          path: 'child',
        }],
      }],
    } as unknown as NuxtApp

    const plainContents = await nuxtConfigTemplate.getContents!({ nuxt, app: plainApp, options: {} })
    expect(plainContents).toContain('export const componentIslands = false')
    expect(plainContents).toContain('export const componentIslandsActive = false')
  })
})
