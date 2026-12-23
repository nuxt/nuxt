import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { dirname, isAbsolute, join, resolve } from 'pathe'
import { rolldown } from 'rolldown'
import { createHooks } from 'hookable'
import type { GenerateAppOptions, Nuxt, NuxtHooks, ResolvedNuxtTemplate, WatchEvent } from '@nuxt/schema'
import { createServerAutoImports, resolveNestedServerUtilsDirs, resolveServerImportDirs, watchServerAutoImports } from '../src/auto-imports.ts'
import { ServerAutoImportsPlugin, serverImportSourcesPlugin, serverImportsModulePlugin } from '../src/auto-imports-plugin.ts'
import { ALL_NITRO_LEGACY_OPTIONS } from '../../nitro-compat/src/scope.ts'
import { getLegacyOnlyImportsPreset, getServerImportsPresets } from '../../nitro-compat/src/imports.ts'
import { nitroBuildDiagnostics } from '../src/diagnostics.ts'
import { getH3ImportsPreset, nuxtServerImportsPreset, serverImportsBase, v2ImportsPreset } from '../src/imports.ts'
import { getLayerNodeModulesExcludePattern } from '../src/utils.ts'

const TYPE_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts', '.ts', '.mts', '.js', '.mjs']

function mockNuxt (): Nuxt {
  return {
    options: {
      rootDir: '/app',
      srcDir: '/app',
      ignore: [],
      imports: { scan: false },
      _layers: [],
    },
  } as unknown as Nuxt
}

function createNestedUtilsFixture (): Nuxt {
  const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-nested-'))
  const layerDir = join(rootDir, 'layer')
  const files: Record<string, string> = {
    'server/utils/top.ts': 'export const useTopLevelUtil = () => {}',
    'server/utils/admin/oauth.ts': 'export const requireAdminSession = () => {}\nexport interface AdminSession {}',
    'layer/server/utils/deeply/nested/util.ts': 'export const useLayerNestedUtil = () => {}',
    'server/types/nested/type.ts': 'export interface NestedServerType {}',
    'shared/utils/nested/util.ts': 'export const useNestedSharedUtil = () => {}',
    'shared/types/nested/type.ts': 'export interface NestedSharedType {}',
  }
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(rootDir, path)), { recursive: true })
    writeFileSync(join(rootDir, path), contents + '\n')
  }
  const nuxt = mockNuxt()
  nuxt.options.rootDir = rootDir
  nuxt.options.srcDir = rootDir
  nuxt.options.imports = {} as Nuxt['options']['imports']
  nuxt.options._layers = [{ cwd: rootDir, config: { rootDir } }, { cwd: layerDir, config: { rootDir: layerDir } }] as unknown as Nuxt['options']['_layers']
  return nuxt
}

describe('createServerAutoImports', () => {
  it('names package subpaths as written rather than as a path on disk', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, presets: [...v2ImportsPreset, await getH3ImportsPreset()] },
      typesDir,
    )

    await autoImports.writeTypes()

    const contents = readFileSync(autoImports.globalsPath, 'utf8')
    const referenced = [...new Set([...contents.matchAll(/import\('([^']+)'\)/g)].map(m => m[1]!))]
    expect(referenced.length).toBeGreaterThan(0)

    expect(referenced.filter(s => s.includes('node_modules'))).toEqual([])
    expect(referenced).toContain('nitro/h3')
    expect(referenced).toContain('nitro/cache')
  })

  it('auto-imports the portable server surface rather than the runtime it delegates to', async () => {
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, presets: [nuxtServerImportsPreset, ...v2ImportsPreset, await getH3ImportsPreset()] },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
    )

    const imports = await autoImports.getImports()
    const sourceOf = (name: string) => imports.filter(i => (i.as ?? i.name) === name).map(i => i.from)

    for (const name of ['defineHandler', 'defineEventHandler', 'createError', 'getQuery', 'readBody', 'getCookie', 'useRuntimeConfig', 'getRouteRules', 'readValidatedBody', 'getRouterParam', 'handleCors']) {
      expect(sourceOf(name), name).toEqual(['nuxt/server'])
    }

    expect(sourceOf('readRawBody')).toEqual(['nitro/h3'])
  })

  it('resolves a local type path to a declaration TypeScript can follow', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, imports: [{ name: 'withBaseURL', from: resolve(import.meta.dirname, '../src/runtime/utils/base.ts') }] },
      typesDir,
    )

    await autoImports.writeTypes()

    const declarationPath = autoImports.globalsPath
    const contents = readFileSync(declarationPath, 'utf8')
    const referenced = [...new Set([...contents.matchAll(/import\('([^']+)'\)/g)].map(m => m[1]!))]

    expect(referenced).toHaveLength(1)
    expect(referenced[0]).toMatch(/^\.\.?\//)
    const target = resolve(dirname(declarationPath), referenced[0]!)
    expect(TYPE_EXTENSIONS.some(ext => existsSync(target + ext))).toBe(true)
  })

  it('declares an import from the module its types are read from', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, presets: await getServerImportsPresets(ALL_NITRO_LEGACY_OPTIONS, serverImportsBase) },
      typesDir,
    )

    await autoImports.writeTypes()

    const declarations = readFileSync(autoImports.globalsPath, 'utf8')
    const module = readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')
    expect(declarations).toContain('const useAppConfig: typeof import(\'nuxt/server\').useAppConfig')
    expect(module).toMatch(/^export \{[^}]*\buseAppConfig\b[^}]*\} from 'nuxt\/server';$/m)
    expect(module).not.toContain('declare global')
  })

  it('renders declarations without the excluded values', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      {
        autoImport: true,
        presets: await getServerImportsPresets(ALL_NITRO_LEGACY_OPTIONS, serverImportsBase),
        imports: [{ name: 'H3Event', from: 'nitro/h3', type: true }],
      },
      typesDir,
    )

    const declarations = await autoImports.renderDeclarations()
    const filtered = await autoImports.renderDeclarations(new Set(['useAppConfig', 'H3Event']))
    expect(declarations).toContain('const useAppConfig: typeof import(\'nuxt/server\').useAppConfig')
    expect(declarations).toContain('  // @ts-ignore\n  export type { H3Event } from \'nitro/h3\'\n  // @ts-ignore\n  import(\'nitro/h3\')')
    expect(filtered).toBe(declarations.replace(/^ {2}const useAppConfig: .*\n/m, ''))
  })

  it('leaves imports with `dtsDisabled` out of the declarations but not the module', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, imports: [{ name: 'buildAssetsURL', as: '__buildAssetsURL', from: '#internal/nuxt/paths', dtsDisabled: true }] },
      typesDir,
    )

    await autoImports.writeTypes()

    expect(readFileSync(autoImports.globalsPath, 'utf8')).not.toContain('__buildAssetsURL')
    expect(readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')).not.toContain('__buildAssetsURL')
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).toContain('__buildAssetsURL')
  })

  it('emits a module even when there are no imports to declare', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(mockNuxt(), { autoImport: true }, typesDir)

    await autoImports.writeTypes()

    expect(readFileSync(autoImports.globalsPath, 'utf8')).toContain('export {}')
    expect(readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')).toContain('export {}')
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).toContain('export {}')
  })

  it('serves `#imports/server` and `#imports` without the generated module on disk', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const util = join(typesDir, 'util.ts')
    writeFileSync(util, 'export const useThing = () => \'from-util\'\n')
    const autoImports = createServerAutoImports(mockNuxt(), { autoImport: true, imports: [{ name: 'useThing', from: util }] }, typesDir)

    const build = await rolldown({ input: ['#imports/server', '#imports'], plugins: [serverImportsModulePlugin(autoImports)] })
    try {
      const { output } = await build.generate({ format: 'esm' })
      expect(output.map(o => o.type === 'chunk' ? o.code : '').join('\n')).toContain('from-util')
    } finally {
      await build.close()
    }
    expect(existsSync(autoImports.importsModulePath + '.mjs')).toBe(false)
  })

  it('still re-exports registered imports when auto-importing is disabled', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: false, imports: [{ name: 'withBaseURL', from: resolve(import.meta.dirname, '../src/runtime/utils/base.ts') }] },
      typesDir,
    )

    await autoImports.writeTypes()

    const module = readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')
    const declarations = readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')
    expect(module).toContain('export { withBaseURL }')
    expect(declarations).toContain('export { withBaseURL }')
    expect(readFileSync(autoImports.globalsPath, 'utf8')).not.toContain('declare global')

    const injected = await autoImports.injectImports('export default withBaseURL("/")', '/app/server/api/index.ts')
    expect(injected).toBeUndefined()
  })

  it('injects an import for an identifier used in a TypeScript-only expression', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, presets: [{ from: 'nitro/h3', imports: ['defineEventHandler'] }] },
      typesDir,
    )

    const code = `export default defineEventHandler(() => ({ a: 1 }) as { a: number } | { b: string })`
    const result = await autoImports.injectImports(code, '/app/server/api/union.ts')

    expect(result?.s.hasChanged()).toBe(true)
    expect(result!.s.toString()).toContain('defineEventHandler')
    expect(result!.s.toString()).toMatch(/^import /m)
  })

  it('does not inject an import for a name a local binding shadows', async () => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-'))
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, imports: [{ name: 'defineEventHandler', from: 'nitro/h3' }] },
      typesDir,
    )

    for (const code of [
      'export function f (defineEventHandler) { return defineEventHandler }',
      'export function f () { const defineEventHandler = 1; return defineEventHandler }',
    ]) {
      const result = await autoImports.injectImports(code, '/app/server/utils/shadow.ts')
      expect(result?.s.hasChanged()).toBe(false)
    }
  })

  it('prefers a project server util over one from an extended layer', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-layers-'))
    const layerDir = join(rootDir, 'layer')
    for (const [dir, value] of [[rootDir, 'root'], [layerDir, 'layer']] as const) {
      mkdirSync(join(dir, 'server/utils'), { recursive: true })
      writeFileSync(join(dir, 'server/utils/useMyServerUtil.ts'), `export const useMyServerUtil = () => '${value}'\n`)
    }
    const nuxt = mockNuxt()
    nuxt.options.rootDir = rootDir
    nuxt.options.srcDir = rootDir
    nuxt.options._layers = [{ cwd: rootDir, config: { rootDir } }, { cwd: layerDir, config: { rootDir: layerDir } }] as unknown as Nuxt['options']['_layers']

    const autoImports = createServerAutoImports(
      nuxt,
      { autoImport: true, dirs: [join(rootDir, 'server/utils'), join(layerDir, 'server/utils')] },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
    )

    const imports = await autoImports.getImports()
    expect(imports.filter(i => i.name === 'useMyServerUtil').map(i => i.from)).toEqual([join(rootDir, 'server/utils/useMyServerUtil.ts')])
  })

  it('only auto-imports server utils directly in `server/utils/` by default', async () => {
    const nuxt = createNestedUtilsFixture()

    const autoImports = createServerAutoImports(
      nuxt,
      { autoImport: true, dirs: resolveServerImportDirs(nuxt) },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
    )

    const imports = await autoImports.getImports()
    expect(imports.map(i => i.name)).toEqual(['useTopLevelUtil'])
  })

  it('scans root-relative and overlapping directories and discovers initially missing directories', async () => {
    const nuxt = createNestedUtilsFixture()
    const rootDir = nuxt.options.rootDir
    const autoImports = createServerAutoImports(
      nuxt,
      {
        autoImport: true,
        presets: [],
        dirs: [
          'server/utils',
          join(rootDir, 'server/utils'),
          'server/utils/**',
          'not-created-yet',
        ],
      },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
    )

    const initial = (await autoImports.getImports()).filter(i => !i.type)
    expect(initial.map(i => i.as ?? i.name).sort()).toEqual(['requireAdminSession', 'useTopLevelUtil'])

    mkdirSync(join(rootDir, 'not-created-yet'), { recursive: true })
    writeFileSync(join(rootDir, 'not-created-yet/late.ts'), 'export const useLateDirectory = () => 1\n')
    expect((await autoImports.refresh()).runtimeChanged).toBe(true)
    expect((await autoImports.getImports()).filter(i => !i.type).map(i => i.as ?? i.name).sort()).toEqual([
      'requireAdminSession',
      'useLateDirectory',
      'useTopLevelUtil',
    ])
  })

  it('auto-imports server utils nested in subdirectories of each layer with `nestedUtils`', async () => {
    const nuxt = createNestedUtilsFixture()

    const autoImports = createServerAutoImports(
      nuxt,
      { autoImport: true, dirs: resolveServerImportDirs(nuxt, { nestedUtils: true }) },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
    )

    const imports = await autoImports.getImports()
    expect(imports.map(i => i.name).sort()).toEqual(['AdminSession', 'requireAdminSession', 'useLayerNestedUtil', 'useTopLevelUtil'])

    await autoImports.writeTypes()
    const declarations = readFileSync(autoImports.globalsPath, 'utf8')
    expect(declarations).toContain('const requireAdminSession: typeof import(')
    expect(declarations).toContain('const useLayerNestedUtil: typeof import(')
  })

  it('warns once when a nested server util is used without an import', async () => {
    const nuxt = createNestedUtilsFixture()
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9006').mockImplementation(() => ({}) as any)

    const autoImports = createServerAutoImports(
      nuxt,
      { autoImport: true, dirs: resolveServerImportDirs(nuxt) },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      { nestedUtilsDirs: resolveNestedServerUtilsDirs(nuxt) },
    )

    const handler = join(nuxt.options.rootDir, 'server/api/admin.ts')
    const code = 'export default (): AdminSession => [requireAdminSession(), useTopLevelUtil()]'
    await autoImports.injectImports(code, handler)
    await autoImports.injectImports(code, handler)
    await autoImports.injectImports(`import { requireAdminSession } from '../utils/admin/oauth'\n${code}`, join(nuxt.options.rootDir, 'server/api/imported.ts'))
    await autoImports.injectImports('export default (useLayerNestedUtil: () => void) => useLayerNestedUtil()', join(nuxt.options.rootDir, 'server/api/shadowed.ts'))

    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({
      file: 'server/api/admin.ts',
      count: 1,
      names: '`requireAdminSession` (from `server/utils/admin/oauth.ts`)',
    })
    report.mockRestore()
  })

  it('reports server utilities used without an import while their presets are disabled', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9007').mockImplementation(() => ({}) as any)
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, imports: [{ name: 'useLocal', from: '/app/server/utils/local.ts' }] },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      { disabledPresets: [nuxtServerImportsPreset, ...v2ImportsPreset] },
    )

    const cached = 'export const fetchPackage = defineCachedFunction(() => useLocal())'
    await autoImports.injectImports(cached, '/app/server/utils/npm.ts')
    await autoImports.injectImports(cached, '/app/server/utils/npm.ts')
    await autoImports.injectImports('export default defineEventHandler(event => getQuery(event))', '/app/server/api/query.ts')
    await autoImports.injectImports('import { defineEventHandler } from \'nuxt/server\'\nexport default defineEventHandler(() => 1)', '/app/server/api/imported.ts')
    await autoImports.injectImports('export default defineNitroPlugin(() => {})', '/app/server/plugins/setup.ts')

    await vi.waitFor(() => expect(report).toHaveBeenCalled())
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({
      count: 3,
      files: '`server/api/query.ts` (`defineEventHandler`, `getQuery`)\n  - `server/plugins/setup.ts` (`defineNitroPlugin`)\n  - `server/utils/npm.ts` (`defineCachedFunction`)',
      imports: '`import { defineEventHandler, getQuery } from \'nuxt/server\'`, `import { definePlugin as defineNitroPlugin } from \'nitro\'`, `import { defineCachedFunction } from \'nitro/cache\'`',
    })
    report.mockRestore()
  })

  it('reports Nitro v2 auto-imports that only the compat layer provides', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9019').mockImplementation(() => ({}) as any)
    onTestFinished(() => report.mockRestore())
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true, presets: [nuxtServerImportsPreset, ...v2ImportsPreset] },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      { legacyOnlyPresets: getLegacyOnlyImportsPreset() },
    )

    const tool = 'export default defineEventHandler(() => getRequestURL(useEvent()))'
    const first = await autoImports.injectImports(tool, '/app/server/mcp/tools/search.ts')
    await autoImports.injectImports(tool, '/app/server/mcp/tools/search.ts')
    const render = await autoImports.injectImports('export default defineRenderHandler(() => ({ body: useEvent().path }))', '/app/server/routes/render.ts')
    await autoImports.injectImports('import { useEvent } from \'./event\'\nexport default defineEventHandler(() => useEvent())', '/app/server/api/imported.ts')
    await autoImports.injectImports('export default (useEvent: () => void) => useEvent()', '/app/server/api/shadowed.ts')
    await autoImports.injectImports('export default (ctx: any) => ctx.useEvent()', '/app/server/api/property.ts')

    expect(first?.s.toString()).not.toContain('import { useEvent }')
    expect(render?.s.toString()).toBe('export default defineRenderHandler(() => ({ body: useEvent().path }))')

    await vi.waitFor(() => expect(report).toHaveBeenCalled())
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({
      count: 2,
      files: '`server/mcp/tools/search.ts` (`useEvent`)\n  - `server/routes/render.ts` (`defineRenderHandler`, `useEvent`)',
      hints: 'For `defineRenderHandler`, use `defineHandler` from `nuxt/server` and return a `Response`, or set `event.res.status` and `event.res.headers` and return the body directly. For `useEvent`, pass the `event` your handler receives down to where you need it, or call `useRequest()` from `nitro/context` if the request is enough (requires `experimental.asyncContext`).',
    })
  })

  it('reports NUXT_B9019 for a call that is spread', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9019').mockImplementation(() => ({}) as any)
    onTestFinished(() => report.mockRestore())
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      { legacyOnlyPresets: getLegacyOnlyImportsPreset() },
    )

    await autoImports.injectImports('export default () => ({ ...useEvent().context })', '/app/server/api/spread.ts')

    await vi.waitFor(() => expect(report).toHaveBeenCalledWith(expect.objectContaining({ files: '`server/api/spread.ts` (`useEvent`)' })))
  })

  it('drops a pending NUXT_B9019 report once the file is fixed, and reports it again when it comes back', async () => {
    vi.useFakeTimers()
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9019').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      vi.useRealTimers()
      report.mockRestore()
    })
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      { legacyOnlyPresets: getLegacyOnlyImportsPreset() },
    )
    const file = '/app/server/api/fixed.ts'
    const used = 'export default () => useEvent().path'
    const imported = 'import { useEvent } from \'./event\'\nexport default () => useEvent().path'
    const removed = 'export default () => 1'

    for (const fixed of [imported, removed]) {
      await autoImports.injectImports(used, file)
      await autoImports.injectImports(fixed, file)
      vi.runAllTimers()
      expect(report).not.toHaveBeenCalled()
    }

    for (const fixed of [imported, removed]) {
      await autoImports.injectImports(used, file)
      await autoImports.injectImports(used, file)
      vi.runAllTimers()
      expect(report).toHaveBeenCalledTimes(1)
      report.mockClear()
      await autoImports.injectImports(fixed, file)
    }
  })

  it('caps batched NUXT_B9019 reports at 10 files and scopes hints to reported names', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9019').mockImplementation(() => ({}) as any)
    onTestFinished(() => report.mockRestore())
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      { legacyOnlyPresets: getLegacyOnlyImportsPreset() },
    )

    for (let i = 1; i <= 12; i++) {
      const n = String(i).padStart(2, '0')
      await autoImports.injectImports('export default defineRenderHandler(() => ({ body: "ok" }))', `/app/server/routes/render-${n}.ts`)
    }

    await vi.waitFor(() => expect(report).toHaveBeenCalled())
    expect(report).toHaveBeenCalledTimes(1)
    const call = report.mock.calls[0]![0]
    expect(call.count).toBe(12)
    expect(call.files.split('\n  - ')).toHaveLength(11)
    expect(call.files).toContain('and 2 more')
    expect(call.hints).toBe('For `defineRenderHandler`, use `defineHandler` from `nuxt/server` and return a `Response`, or set `event.res.status` and `event.res.headers` and return the body directly.')
  })

  it('reports NUXT_B9019 alongside NUXT_B9007 when server auto-imports are off', async () => {
    const presetReport = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9007').mockImplementation(() => ({}) as any)
    const legacyReport = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9019').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      presetReport.mockRestore()
      legacyReport.mockRestore()
    })
    const autoImports = createServerAutoImports(
      mockNuxt(),
      { autoImport: true },
      mkdtempSync(join(tmpdir(), 'server-auto-imports-')),
      {
        disabledPresets: [nuxtServerImportsPreset, ...v2ImportsPreset],
        legacyOnlyPresets: getLegacyOnlyImportsPreset(),
      },
    )

    const code = 'export default defineEventHandler(() => getRequestURL(useEvent()))'
    const result = await autoImports.injectImports(code, '/app/server/api/check.ts')
    expect(result?.s.toString()).toBe(code)

    await vi.waitFor(() => {
      expect(presetReport).toHaveBeenCalled()
      expect(legacyReport).toHaveBeenCalled()
    })
    expect(presetReport).toHaveBeenCalledWith(expect.objectContaining({
      count: 1,
      files: '`server/api/check.ts` (`defineEventHandler`, `getRequestURL`)',
    }))
    expect(legacyReport).toHaveBeenCalledWith({
      count: 1,
      files: '`server/api/check.ts` (`useEvent`)',
      hints: 'For `useEvent`, pass the `event` your handler receives down to where you need it, or call `useRequest()` from `nitro/context` if the request is enough (requires `experimental.asyncContext`).',
    })
  })

  it.each([
    ['without', []],
    ['with', [nuxtServerImportsPreset, ...v2ImportsPreset]],
  ])('reports server code relying on a global `$fetch` %s disabled presets', async (_, disabledPresets) => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9011').mockImplementation(() => ({}) as any)
    const presetReport = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9007').mockImplementation(() => ({}) as any)
    const autoImports = createServerAutoImports(mockNuxt(), { autoImport: true }, mkdtempSync(join(tmpdir(), 'server-auto-imports-')), { disabledPresets, nitroV2CompatActive: () => false })

    const handler = 'export default () => $fetch(\'/api/probe\')'
    await autoImports.injectImports(handler, '/app/server/api/proxy.ts')
    await autoImports.injectImports(handler, '/app/server/api/proxy.ts')
    await autoImports.injectImports('export const load = () => $fetch(\'https://example.com\')', '/app/server/utils/load.ts')
    await autoImports.injectImports('import { $fetch } from \'ofetch\'\nexport default () => $fetch(\'/\')', '/app/server/api/imported.ts')
    await autoImports.injectImports('export default (app) => app.$fetch(\'/\')', '/app/server/api/property.ts')
    await autoImports.injectImports('import { defineHandler } from \'nitro/h3\'\nexport default defineHandler(event => $fetch(\'/api/probe\', { query: getQuery(event) }))', '/app/server/api/query.ts')

    await vi.waitFor(() => expect(report).toHaveBeenCalled())
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({
      count: 3,
      files: '`server/api/proxy.ts`\n  - `server/api/query.ts`\n  - `server/utils/load.ts`',
    })
    if (disabledPresets.length) {
      await vi.waitFor(() => expect(presetReport).toHaveBeenCalled())
      expect(presetReport).toHaveBeenCalledWith(expect.objectContaining({ count: 1, files: '`server/api/query.ts` (`getQuery`)' }))
    } else {
      expect(presetReport).not.toHaveBeenCalled()
    }
    report.mockRestore()
    presetReport.mockRestore()
  })

  it('leaves server code relying on a global `$fetch` alone while the Nitro v2 compat layer provides one', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9011').mockImplementation(() => ({}) as any)
    const presetReport = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9007').mockImplementation(() => ({}) as any)
    const autoImports = createServerAutoImports(mockNuxt(), { autoImport: true }, mkdtempSync(join(tmpdir(), 'server-auto-imports-')), {
      disabledPresets: [nuxtServerImportsPreset, ...v2ImportsPreset],
      nitroV2CompatActive: () => true,
    })

    await autoImports.injectImports('export default () => $fetch(\'/api/probe\')', '/app/server/api/proxy.ts')
    await autoImports.injectImports('import { defineHandler } from \'nitro/h3\'\nexport default defineHandler(event => $fetch(\'/api/probe\', { query: getQuery(event) }))', '/app/server/api/query.ts')

    await vi.waitFor(() => expect(presetReport).toHaveBeenCalled())
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(report).not.toHaveBeenCalled()
    report.mockRestore()
    presetReport.mockRestore()
  })

  it.each([false, true])('retains global fetch diagnostics with deferred presets (nonempty: %s)', async (nonempty) => {
    const typesDir = mkdtempSync(join(tmpdir(), 'server-deferred-presets-'))
    onTestFinished(() => rmSync(typesDir, { recursive: true, force: true }))
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9011').mockImplementation(() => ({}) as any)
    onTestFinished(() => report.mockRestore())
    let loads = 0
    const autoImports = createServerAutoImports(mockNuxt(), { autoImport: true }, typesDir, {
      disabledPresets: () => {
        loads++
        return Promise.resolve(nonempty ? [nuxtServerImportsPreset, ...v2ImportsPreset] : [])
      },
      nitroV2CompatActive: () => false,
    })
    await autoImports.writeTypes()
    expect(loads).toBe(0)
    const code = 'export default () => $fetch(\'/api/probe\')'
    const results = await Promise.all([
      autoImports.injectImports(code, '/app/server/api/a.ts'),
      autoImports.injectImports(code, '/app/server/api/b.ts'),
    ])
    expect(loads).toBe(1)
    for (const result of results) {
      expect(result?.s.toString()).toBe(code)
    }
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith({
      count: 2,
      files: '`server/api/a.ts`\n  - `server/api/b.ts`',
    }))
  })

  it.each([
    ['with a runtime entry', { '.': { types: './index.d.mts', default: './index.mjs' } }],
    ['that only declares types', { '.': { types: './index.d.mts' } }],
  ])('types a registered import from the module directory that can resolve its `typeFrom`, a package %s', async (_, exports) => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-module-types-'))
    const files: Record<string, string> = {
      'module/node_modules/module-types/package.json': JSON.stringify({ name: 'module-types', type: 'module', exports }),
      ...'default' in exports['.'] && { 'module/node_modules/module-types/index.mjs': '' },
      'module/node_modules/module-types/index.d.mts': 'export declare const useTyped: () => \'typed\'',
      'node_modules/root-dep/package.json': JSON.stringify({ name: 'root-dep', type: 'module', exports: './index.mjs' }),
      'node_modules/root-dep/index.mjs': 'export const useTyped = () => \'typed\'',
    }
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(rootDir, path)), { recursive: true })
      writeFileSync(join(rootDir, path), contents + '\n')
    }
    const nuxt = mockNuxt()
    nuxt.options.rootDir = rootDir
    nuxt.options.modulesDir = [join(rootDir, 'node_modules'), join(rootDir, 'module/node_modules')]
    const autoImports = createServerAutoImports(
      nuxt,
      { autoImport: true, imports: [{ name: 'useTyped', from: 'root-dep', typeFrom: 'module-types' }] },
      join(rootDir, '.nuxt'),
    )

    await autoImports.writeTypes()

    expect(readFileSync(autoImports.globalsPath, 'utf8')).toContain('typeof import(\'#internal/server-imports/module-types\')')
    expect(await autoImports.getSourceTypePaths()).toEqual({ '#internal/server-imports/module-types': [join(rootDir, 'module/node_modules/module-types/index.d.mts')] })
  })

  it('resolves a registered bare import from the module directory that can resolve it', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-module-dep-'))
    const files: Record<string, string> = {
      'module/node_modules/module-only-dep/package.json': JSON.stringify({ name: 'module-only-dep', type: 'module', exports: { '.': { types: './index.d.mts', default: './index.mjs' } } }),
      'module/node_modules/module-only-dep/index.mjs': 'export const useModuleOnlyDep = () => \'from-module-dep\'',
      'module/node_modules/module-only-dep/index.d.mts': 'export declare const useModuleOnlyDep: () => \'from-module-dep\'',
      'node_modules/root-dep/package.json': JSON.stringify({ name: 'root-dep', type: 'module', exports: './index.mjs' }),
      'node_modules/root-dep/index.mjs': 'export const useRootDep = () => \'from-root-dep\'',
      'server/api/injected.ts': 'export default () => [useModuleOnlyDep(), useRootDep()]',
    }
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(rootDir, path)), { recursive: true })
      writeFileSync(join(rootDir, path), contents + '\n')
    }
    const nuxt = mockNuxt()
    nuxt.options.rootDir = rootDir
    nuxt.options.modulesDir = [join(rootDir, 'node_modules'), join(rootDir, 'module/node_modules')]
    const autoImports = createServerAutoImports(
      nuxt,
      { autoImport: true, imports: [{ name: 'useModuleOnlyDep', from: 'module-only-dep' }, { name: 'useRootDep', from: 'root-dep' }] },
      join(rootDir, '.nuxt'),
    )

    await autoImports.writeTypes()

    expect(await autoImports.renderModule()).toContain('export { useModuleOnlyDep } from \'module-only-dep\'')
    const declarations = readFileSync(autoImports.globalsPath, 'utf8')
    expect(declarations).toContain('typeof import(\'#internal/server-imports/module-only-dep\')')
    expect(readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')).toContain('export { useModuleOnlyDep } from \'#internal/server-imports/module-only-dep\'')
    expect(declarations).toContain('typeof import(\'root-dep\')')
    expect(await autoImports.getSourceTypePaths()).toEqual({ '#internal/server-imports/module-only-dep': [join(rootDir, 'module/node_modules/module-only-dep/index.d.mts')] })

    const build = await rolldown({
      input: ['#imports/server', join(rootDir, 'server/api/injected.ts')],
      plugins: [
        serverImportsModulePlugin(autoImports),
        ServerAutoImportsPlugin.rolldown({ autoImports, buildDir: join(rootDir, '.nuxt'), exclude: [] }),
        serverImportSourcesPlugin(autoImports),
      ],
    })
    try {
      const { output } = await build.generate({ format: 'esm' })
      const chunks = output.filter(o => o.type === 'chunk')
      const fileNames = new Set(output.map(o => o.fileName))
      expect(chunks.flatMap(chunk => chunk.imports).filter(id => !fileNames.has(id))).toEqual([])
      expect(chunks.map(chunk => chunk.code).join('\n')).toContain('from-module-dep')
    } finally {
      await build.close()
    }
  })

  it('resolves `#imports` to a path inside the types directory', () => {
    const typesDir = '/app/.nuxt'
    const autoImports = createServerAutoImports(mockNuxt(), { autoImport: true }, typesDir)

    expect(isAbsolute(autoImports.importsModulePath)).toBe(true)
    expect(autoImports.importsModulePath.startsWith(typesDir)).toBe(true)
  })

  it('preserves explicit extensions and resolves extensionless module files for absolute auto-imports', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-ext-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    const runtimeDir = join(rootDir, 'module/runtime')
    mkdirSync(join(runtimeDir, 'dir-mjs'), { recursive: true })
    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(runtimeDir, 'legacy.mjs'), 'export const useLegacy = () => ({ legacy: true })\n')
    writeFileSync(join(runtimeDir, 'legacy-cjs.cjs'), 'exports.useLegacyCjs = function () { return { cjs: true } }\n')
    writeFileSync(join(runtimeDir, 'typed.mjs'), 'export const useTyped = () => ({ raw: 1 })\n')
    writeFileSync(join(runtimeDir, 'typed.d.mts'), 'export declare const useTyped: () => { dmts: true }\n')
    writeFileSync(join(runtimeDir, 'unbuild.mjs'), 'export const useUnbuild = () => ({ raw: 1 })\n')
    writeFileSync(join(runtimeDir, 'unbuild.d.ts'), 'export declare const useUnbuild: () => { dts: true }\n')
    writeFileSync(join(runtimeDir, 'only-dmts.d.mts'), 'export declare const useOnlyDmts: () => { onlyDmts: true }\n')
    writeFileSync(join(runtimeDir, 'esm.mts'), 'export const useEsm = (): { mts: true } => ({ mts: true })\n')
    writeFileSync(join(runtimeDir, 'cjs.cts'), 'export const useCjs = (): { cts: true } => ({ cts: true })\n')
    writeFileSync(join(runtimeDir, 'dir-mjs/index.mjs'), 'export const useDirMjs = () => ({ dirMjs: true })\n')

    const nuxt = mockNuxt()
    nuxt.options.rootDir = rootDir
    const autoImports = createServerAutoImports(
      nuxt,
      {
        autoImport: true,
        imports: [
          { name: 'useLegacy', from: join(runtimeDir, 'legacy') },
          { name: 'useLegacyCjs', from: join(runtimeDir, 'legacy-cjs') },
          { name: 'useTyped', from: join(runtimeDir, 'typed.mjs') },
          { name: 'useUnbuild', from: join(runtimeDir, 'unbuild.mjs') },
          { name: 'useOnlyDmts', from: join(runtimeDir, 'only-dmts') },
          { name: 'useEsm', from: join(runtimeDir, 'esm.mts') },
          { name: 'useCjs', from: join(runtimeDir, 'cjs.cts') },
          { name: 'useDirMjs', from: join(runtimeDir, 'dir-mjs') },
        ],
      },
      join(rootDir, '.nuxt'),
    )

    await autoImports.writeTypes()

    const globalsPath = autoImports.globalsPath
    const globals = readFileSync(globalsPath, 'utf8')
    const declarationPath = autoImports.importsModulePath + '.d.ts'
    const declarations = readFileSync(declarationPath, 'utf8')

    for (const [name, specifier] of [
      ['useLegacy', '../../module/runtime/legacy.mjs'],
      ['useLegacyCjs', '../../module/runtime/legacy-cjs.cjs'],
      ['useTyped', '../../module/runtime/typed.mjs'],
      ['useUnbuild', '../../module/runtime/unbuild.js'],
      ['useOnlyDmts', '../../module/runtime/only-dmts.mjs'],
      ['useEsm', '../../module/runtime/esm.mts'],
      ['useCjs', '../../module/runtime/cjs.cts'],
      ['useDirMjs', '../../module/runtime/dir-mjs/index.mjs'],
    ]) {
      expect(globals).toContain(`const ${name}: typeof import('${specifier}').${name}`)
      expect(declarations).toContain(`export { ${name} } from '${specifier}';`)
    }

    const globalProbePath = join(rootDir, 'global-probe.ts')
    writeFileSync(globalProbePath, 'export const probe = [useLegacy(), useLegacyCjs(), useTyped(), useUnbuild(), useOnlyDmts(), useEsm(), useCjs(), useDirMjs()] as const\n')

    const barrelProbePath = join(rootDir, 'barrel-probe.ts')
    writeFileSync(barrelProbePath, [
      `import { useLegacy, useLegacyCjs, useTyped, useUnbuild, useOnlyDmts, useEsm, useCjs, useDirMjs } from './.nuxt/types/server-imports.js'`,
      'export const probe = [useLegacy(), useLegacyCjs(), useTyped(), useUnbuild(), useOnlyDmts(), useEsm(), useCjs(), useDirMjs()] as const',
    ].join('\n') + '\n')

    const expected = 'readonly [{ legacy: boolean; }, { cjs: boolean; }, { dmts: true; }, { dts: true; }, { onlyDmts: true; }, { mts: true; }, { cts: true; }, { dirMjs: boolean; }]'

    for (const compilerOptions of [
      { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler },
      { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
    ]) {
      const program = ts.createProgram([globalsPath, declarationPath, globalProbePath, barrelProbePath], {
        ...compilerOptions,
        target: ts.ScriptTarget.ESNext,
        allowJs: true,
        allowImportingTsExtensions: true,
        noEmit: true,
        strict: true,
        skipLibCheck: false,
      })
      for (const filePath of [globalsPath, declarationPath, globalProbePath, barrelProbePath]) {
        expect(program.getSemanticDiagnostics(program.getSourceFile(filePath)!)).toEqual([])
      }

      const checker = program.getTypeChecker()
      for (const filePath of [globalProbePath, barrelProbePath]) {
        const probeFile = program.getSourceFile(filePath)!
        const resolvedTypes: string[] = []
        probeFile.forEachChild((node) => {
          if (ts.isVariableStatement(node)) {
            resolvedTypes.push(checker.typeToString(checker.getTypeAtLocation(node.declarationList.declarations[0]!)))
          }
        })
        expect(resolvedTypes).toEqual([expected])
      }
    }
  })

  it('resolves namespace, renamed and type-only exports from the declaration barrel', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-barrel-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ type: 'module' }))
    const from = join(rootDir, 'runtime.mjs')
    writeFileSync(from, 'export const original = () => \'runtime\'\n')
    writeFileSync(join(rootDir, 'runtime.d.mts'), 'export declare const original: () => \'typed\'\nexport interface RuntimeMeta { ok: true }\n')

    const autoImports = createServerAutoImports(
      mockNuxt(),
      {
        autoImport: false,
        imports: [
          { name: 'original', as: 'renamed', from },
          { name: '*', as: 'runtime', type: true, from },
          { name: '*', as: 'runtime', from },
          { name: 'RuntimeMeta', type: true, from },
        ],
      },
      join(rootDir, '.nuxt'),
    )

    await autoImports.writeTypes()

    const declarationPath = autoImports.importsModulePath + '.d.ts'
    const declarations = readFileSync(declarationPath, 'utf8')
    expect(declarations).toContain(`export * as runtime from '../../runtime.mjs';`)
    expect(declarations).toContain(`export { original as renamed, type RuntimeMeta } from '../../runtime.mjs';`)

    const probePath = join(rootDir, 'probe.ts')
    writeFileSync(probePath, [
      'import { renamed, runtime } from \'./.nuxt/types/server-imports.js\'',
      'import type { RuntimeMeta } from \'./.nuxt/types/server-imports.js\'',
      'export const probe = [renamed(), runtime.original(), {} as RuntimeMeta] as const',
    ].join('\n') + '\n')

    for (const compilerOptions of [
      { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler },
      { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
    ]) {
      const program = ts.createProgram([declarationPath, probePath], {
        ...compilerOptions,
        target: ts.ScriptTarget.ESNext,
        noEmit: true,
        strict: true,
        verbatimModuleSyntax: true,
        skipLibCheck: false,
      })
      for (const filePath of [declarationPath, probePath]) {
        expect(program.getSemanticDiagnostics(program.getSourceFile(filePath)!)).toEqual([])
      }

      const checker = program.getTypeChecker()
      const types: string[] = []
      program.getSourceFile(probePath)!.forEachChild((node) => {
        if (ts.isVariableStatement(node)) {
          types.push(checker.typeToString(checker.getTypeAtLocation(node.declarationList.declarations[0]!)))
        }
      })
      expect(types).toEqual(['readonly ["typed", "typed", RuntimeMeta]'])
    }
  })

  it('keeps declaration identity for sibling .d.ts, package.json types entries, and relative declaration sources', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-decl-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    const typesDir = join(rootDir, '.nuxt/types')
    const runtimeDir = join(rootDir, 'runtime')
    const pkgDir = join(runtimeDir, 'pkg-dir')
    const typingsDir = join(runtimeDir, 'pkg-typings')
    const mainDir = join(runtimeDir, 'pkg-main')
    const typesVersionsDir = join(runtimeDir, 'pkg-types-versions')
    mkdirSync(typesDir, { recursive: true })
    mkdirSync(pkgDir, { recursive: true })
    mkdirSync(typingsDir, { recursive: true })
    mkdirSync(mainDir, { recursive: true })
    mkdirSync(join(typesVersionsDir, 'modern'), { recursive: true })

    writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ type: 'module' }))
    writeFileSync(join(runtimeDir, 'explicit.ts'), 'export const useExplicit = () => ({ fromTs: true })\n')
    writeFileSync(join(runtimeDir, 'explicit.d.ts'), 'export declare const useExplicit: () => { fromDts: true }\n')
    writeFileSync(join(runtimeDir, 'helper.mts'), 'export const useHelper = (): { fromMts: true } => ({ fromMts: true })\n')
    writeFileSync(join(runtimeDir, 'helper.d.ts'), 'export declare const useHelper: () => { fromDts: true }\n')
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'local-pkg', type: 'module', main: './index.mjs', types: './types.d.ts' }))
    writeFileSync(join(pkgDir, 'index.mjs'), 'export const usePkg = () => ({ fromIndex: true })\n')
    writeFileSync(join(pkgDir, 'types.d.ts'), 'export declare const usePkg: () => { fromPkgTypes: true }\n')
    writeFileSync(join(typingsDir, 'package.json'), JSON.stringify({ name: 'local-typings', types: './types.d.ts', typings: './typings.d.ts' }))
    writeFileSync(join(typingsDir, 'types.d.ts'), 'export declare const useTypings: () => { fromTypes: true }\n')
    writeFileSync(join(typingsDir, 'typings.d.ts'), 'export declare const useTypings: () => { fromTypings: true }\n')
    writeFileSync(join(mainDir, 'package.json'), JSON.stringify({ name: 'local-main', main: './entry.js' }))
    writeFileSync(join(mainDir, 'entry.d.ts'), 'export declare const useMain: () => { fromMain: true }\n')
    writeFileSync(join(mainDir, 'index.mjs'), 'export const useMain = () => ({ fromIndex: true })\n')
    writeFileSync(join(typesVersionsDir, 'package.json'), JSON.stringify({ name: 'local-tv', types: './legacy.d.ts', typesVersions: { '>=4.0': { '*': ['modern/*'] } } }))
    writeFileSync(join(typesVersionsDir, 'legacy.d.ts'), 'export declare const useTypesVersions: () => { legacy: true }\n')
    writeFileSync(join(typesVersionsDir, 'modern/legacy.d.ts'), 'export declare const useTypesVersions: () => { modern: true }\n')
    writeFileSync(join(typesDir, 'custom.d.ts'), 'export declare const useRelativeDts: () => { relativeDts: true }\n')
    writeFileSync(join(typesDir, 'custom-esm.d.mts'), 'export declare const useRelativeDmts: () => { relativeDmts: true }\n')

    const autoImports = createServerAutoImports(
      mockNuxt(),
      {
        autoImport: false,
        imports: [
          { name: 'useExplicit', from: join(runtimeDir, 'explicit.ts'), typeFrom: join(runtimeDir, 'explicit.d.ts') },
          { name: 'useHelper', from: join(runtimeDir, 'helper') },
          { name: 'usePkg', from: pkgDir },
          { name: 'useTypings', from: typingsDir },
          { name: 'useMain', from: mainDir },
          { name: 'useTypesVersions', from: typesVersionsDir },
          { name: 'useRelativeDts', from: 'virtual-a', typeFrom: './custom.d.ts' },
          { name: 'useRelativeDmts', from: 'virtual-b', typeFrom: './custom-esm.d.mts' },
        ],
      },
      join(rootDir, '.nuxt'),
    )

    await autoImports.writeTypes()

    const declarationPath = autoImports.importsModulePath + '.d.ts'
    const declarations = readFileSync(declarationPath, 'utf8')
    expect(declarations).toContain(`export { useExplicit } from '../../runtime/explicit.d';`)
    expect(declarations).toContain(`export { useHelper } from '../../runtime/helper.js';`)
    expect(declarations).toContain(`export { usePkg } from '../../runtime/pkg-dir';`)
    expect(declarations).toContain(`export { useTypings } from '../../runtime/pkg-typings';`)
    expect(declarations).toContain(`export { useMain } from '../../runtime/pkg-main';`)
    expect(declarations).toContain(`export { useTypesVersions } from '../../runtime/pkg-types-versions';`)
    expect(declarations).toContain(`export { useRelativeDts } from './custom.js';`)
    expect(declarations).toContain(`export { useRelativeDmts } from './custom-esm.mjs';`)

    const probePath = join(rootDir, 'probe.ts')
    writeFileSync(probePath, [
      `import { useExplicit, useHelper, usePkg, useTypings, useMain, useTypesVersions, useRelativeDts, useRelativeDmts } from './.nuxt/types/server-imports.js'`,
      'export const probe = [useExplicit(), useHelper(), usePkg(), useTypings(), useMain(), useTypesVersions(), useRelativeDts(), useRelativeDmts()] as const',
    ].join('\n') + '\n')

    const bundlerProgram = ts.createProgram([declarationPath, probePath], {
      module: ts.ModuleKind.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ESNext,
      noEmit: true,
      strict: true,
      skipLibCheck: false,
    })
    for (const filePath of [declarationPath, probePath]) {
      expect(bundlerProgram.getSemanticDiagnostics(bundlerProgram.getSourceFile(filePath)!)).toEqual([])
    }
    const checker = bundlerProgram.getTypeChecker()
    const types: string[] = []
    bundlerProgram.getSourceFile(probePath)!.forEachChild((node) => {
      if (ts.isVariableStatement(node)) {
        types.push(checker.typeToString(checker.getTypeAtLocation(node.declarationList.declarations[0]!)))
      }
    })
    expect(types).toEqual(['readonly [{ fromDts: true; }, { fromDts: true; }, { fromPkgTypes: true; }, { fromTypings: true; }, { fromMain: true; }, { modern: true; }, { relativeDts: true; }, { relativeDmts: true; }]'])
  })
})

describe('ServerAutoImportsPlugin', () => {
  const createPlugin = (layerRoots: string[]) => ServerAutoImportsPlugin.raw({
    autoImports: createServerAutoImports(mockNuxt(), { autoImport: true }, '/app/.nuxt'),
    buildDir: '/app/.nuxt',
    exclude: [getLayerNodeModulesExcludePattern(layerRoots)],
  }, {} as any) as { transformInclude: (id: string) => boolean }

  it('does not transform bundled environment outputs', () => {
    const plugin = createPlugin(['/app/'])

    expect(plugin.transformInclude('/app/server/api/hello.ts')).toBe(true)
    expect(plugin.transformInclude('/app/.nuxt/vite/services-utils.ts')).toBe(true)
    expect(plugin.transformInclude('/app/.nuxt/vite/services/ssr/index.mjs')).toBe(false)
    expect(plugin.transformInclude('/app/.nuxt/dist/server/server.mjs')).toBe(false)
    expect(plugin.transformInclude('/app/.nuxt/dist/server/_nuxt/chunk.mjs')).toBe(false)
    expect(plugin.transformInclude('/app/node_modules/pkg/index.mjs')).toBe(false)
  })

  it('transforms the server code of a layer installed in node_modules', () => {
    const plugin = createPlugin(['/app/', '/app/node_modules/.pnpm/layer@1.0.0/node_modules/layer/'])

    expect(plugin.transformInclude('/app/node_modules/.pnpm/layer@1.0.0/node_modules/layer/server/api/hello.get.ts')).toBe(true)
    expect(plugin.transformInclude('/app/node_modules/.pnpm/layer@1.0.0/node_modules/layer/server/utils/hello.ts')).toBe(true)
    expect(plugin.transformInclude('/app/node_modules/.pnpm/pkg@1.0.0/node_modules/pkg/index.mjs')).toBe(false)
  })
})

describe('watchServerAutoImports', () => {
  async function createWatcherFixture (files: Record<string, string>, options: { dev?: boolean, _prepare?: boolean } = {}) {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-watch-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(rootDir, path)), { recursive: true })
      writeFileSync(join(rootDir, path), contents + '\n')
    }

    const nuxtHooks = createHooks<NuxtHooks>()
    const nuxt = {
      options: {
        rootDir,
        srcDir: rootDir,
        dev: options.dev ?? true,
        _prepare: options._prepare ?? false,
        ignore: [],
        imports: {},
        _layers: [{ cwd: rootDir, config: { rootDir } }],
      },
      hook: nuxtHooks.hook.bind(nuxtHooks),
      callHook: nuxtHooks.callHook.bind(nuxtHooks),
    } as unknown as Nuxt

    const dirs = resolveServerImportDirs(nuxt)
    const typesDir = join(rootDir, '.nuxt')
    const autoImports = createServerAutoImports(nuxt, { autoImport: true, dirs }, typesDir)
    await autoImports.writeTypes()

    const writeTypes = vi.spyOn(autoImports, 'writeTypes')
    const generateApp = vi.fn<(opts?: GenerateAppOptions) => void>()
    nuxt.hook('builder:generateApp', generateApp)

    const nitroHooks = createHooks<{ 'build:reload': () => void }>()
    const reload = vi.fn()
    nitroHooks.hook('build:reload', reload)

    watchServerAutoImports(nuxt, { hooks: nitroHooks as any }, autoImports, dirs)

    const emit = (event: WatchEvent, file: string) => nuxt.callHook('builder:watch', event, file)
    const write = (file: string, contents: string) => {
      mkdirSync(dirname(join(rootDir, file)), { recursive: true })
      writeFileSync(join(rootDir, file), contents + '\n')
    }
    const remove = (file: string) => rmSync(join(rootDir, file), { force: true })

    return { rootDir, autoImports, writeTypes, generateApp, reload, emit, write, remove }
  }

  it('updates declarations, templates, and reloads Nitro when runtime exports change in `server/utils` and `shared/utils`', async () => {
    const { autoImports, writeTypes, generateApp, reload, emit, write } = await createWatcherFixture({
      'server/utils/greeting.ts': 'export const useGreeting = () => \'hello\'',
      'shared/utils/shared.ts': 'export const useShared = () => \'shared\'',
    })

    write('server/utils/greeting.ts', 'export const useGreeting = () => \'hello\'\nexport const useFarewell = () => \'bye\'')
    await emit('change', 'server/utils/greeting.ts')

    expect(writeTypes).toHaveBeenCalledTimes(1)
    expect(generateApp).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(readFileSync(autoImports.globalsPath, 'utf8')).toContain('useFarewell')
    expect(readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')).toContain('useFarewell')
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).toContain('useFarewell')

    const filter = generateApp.mock.calls[0]![0]!.filter!
    expect(filter({ filename: 'types/shared-imports.d.ts' } as ResolvedNuxtTemplate)).toBe(true)
    expect(filter({ filename: 'types/app-server-imports.d.ts' } as ResolvedNuxtTemplate)).toBe(true)
    expect(filter({ filename: 'types/imports.d.ts' } as ResolvedNuxtTemplate)).toBe(false)
    expect(filter({ filename: 'imports.mjs' } as ResolvedNuxtTemplate)).toBe(false)

    write('server/utils/greeting.ts', 'export const useRenamed = () => \'hello\'')
    await emit('change', 'server/utils/greeting.ts')

    expect(writeTypes).toHaveBeenCalledTimes(2)
    expect(generateApp).toHaveBeenCalledTimes(2)
    expect(reload).toHaveBeenCalledTimes(2)
    const globalsAfterRename = readFileSync(autoImports.globalsPath, 'utf8')
    expect(globalsAfterRename).toContain('useRenamed')
    expect(globalsAfterRename).not.toContain('useGreeting')
    expect(globalsAfterRename).not.toContain('useFarewell')

    write('shared/utils/shared.ts', 'export const useShared = () => \'shared\'\nexport const useSharedExtra = () => \'extra\'')
    await emit('change', 'shared/utils/shared.ts')

    expect(writeTypes).toHaveBeenCalledTimes(3)
    expect(generateApp).toHaveBeenCalledTimes(3)
    expect(reload).toHaveBeenCalledTimes(3)
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).toContain('useSharedExtra')

    write('shared/utils/shared.ts', '')
    await emit('change', 'shared/utils/shared.ts')

    expect(writeTypes).toHaveBeenCalledTimes(4)
    expect(generateApp).toHaveBeenCalledTimes(4)
    expect(reload).toHaveBeenCalledTimes(4)
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).not.toContain('useShared')
  })

  it('skips type writes, template updates, and reloads on body-only edits', async () => {
    const { writeTypes, generateApp, reload, emit, write } = await createWatcherFixture({
      'server/utils/greeting.ts': 'export const useGreeting = () => \'v1\'',
      'shared/utils/shared.ts': 'export const useShared = () => \'v1\'',
    })

    write('server/utils/greeting.ts', 'export const useGreeting = () => \'v2\'')
    await emit('change', 'server/utils/greeting.ts')

    write('shared/utils/shared.ts', 'export const useShared = () => \'v2\'')
    await emit('change', 'shared/utils/shared.ts')

    expect(writeTypes).not.toHaveBeenCalled()
    expect(generateApp).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('updates declarations and templates without reloading Nitro on type-only edits', async () => {
    const { autoImports, writeTypes, generateApp, reload, emit, write } = await createWatcherFixture({
      'server/types/info.ts': 'export interface ServerInfo { id: string }',
      'shared/types/shared.ts': 'export interface SharedInfo { name: string }',
      'server/utils/greeting.ts': 'export const useGreeting = () => \'hello\'',
    })

    write('server/types/info.ts', 'export interface ServerInfo { id: string }\nexport type ExtraServerInfo = { ok: boolean }')
    await emit('change', 'server/types/info.ts')

    expect(writeTypes).toHaveBeenCalledTimes(1)
    expect(generateApp).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()
    expect(readFileSync(autoImports.globalsPath, 'utf8')).toContain('ExtraServerInfo')
    expect(readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')).toContain('ExtraServerInfo')

    write('shared/types/shared.ts', 'export interface SharedInfo { name: string }\nexport interface ExtraSharedInfo { count: number }')
    await emit('change', 'shared/types/shared.ts')

    expect(writeTypes).toHaveBeenCalledTimes(2)
    expect(generateApp).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
    expect(readFileSync(autoImports.globalsPath, 'utf8')).toContain('ExtraSharedInfo')

    write('server/utils/greeting.ts', 'export const useGreeting = () => \'hello\'\nexport interface GreetingOptions { loud?: boolean }')
    await emit('change', 'server/utils/greeting.ts')

    expect(writeTypes).toHaveBeenCalledTimes(3)
    expect(generateApp).toHaveBeenCalledTimes(3)
    expect(reload).not.toHaveBeenCalled()
    expect(readFileSync(autoImports.globalsPath, 'utf8')).toContain('GreetingOptions')
  })

  it('reloads Nitro and drops removed symbols on `add` and `unlink`', async () => {
    const { autoImports, writeTypes, generateApp, reload, emit, write, remove } = await createWatcherFixture({
      'server/utils/keep.ts': 'export const useKeep = () => \'keep\'',
    })

    write('server/utils/temp.ts', 'export const useTemp = () => \'temp\'')
    await emit('add', 'server/utils/temp.ts')

    expect(writeTypes).toHaveBeenCalledTimes(1)
    expect(generateApp).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).toContain('useTemp')

    remove('server/utils/temp.ts')
    await emit('unlink', 'server/utils/temp.ts')

    expect(writeTypes).toHaveBeenCalledTimes(2)
    expect(generateApp).toHaveBeenCalledTimes(2)
    expect(reload).toHaveBeenCalledTimes(2)
    expect(readFileSync(autoImports.importsModulePath + '.mjs', 'utf8')).not.toContain('useTemp')
    expect(readFileSync(autoImports.globalsPath, 'utf8')).not.toContain('useTemp')
    expect(readFileSync(autoImports.importsModulePath + '.d.ts', 'utf8')).not.toContain('useTemp')
  })

  it('coalesces overlapping watch events with a trailing rescan', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-coalesce-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    const nuxtHooks = createHooks<NuxtHooks>()
    const nuxt = {
      options: {
        rootDir,
        srcDir: rootDir,
        dev: true,
        _prepare: false,
      },
      hook: nuxtHooks.hook.bind(nuxtHooks),
      callHook: nuxtHooks.callHook.bind(nuxtHooks),
    } as unknown as Nuxt

    let resolveFirst!: (result: { runtimeChanged: boolean, typesChanged: boolean }) => void
    const first = new Promise<{ runtimeChanged: boolean, typesChanged: boolean }>((resolve) => {
      resolveFirst = resolve
    })
    let refreshCalls = 0
    const refresh = vi.fn(() => {
      refreshCalls++
      if (refreshCalls === 1) {
        return first
      }
      return Promise.resolve({ runtimeChanged: false, typesChanged: false })
    })
    const writeTypes = vi.fn(async () => {})
    const generateApp = vi.fn()
    nuxt.hook('builder:generateApp', generateApp)

    const nitroHooks = createHooks<{ 'build:reload': () => void }>()
    const reload = vi.fn()
    nitroHooks.hook('build:reload', reload)

    watchServerAutoImports(nuxt, { hooks: nitroHooks as any }, { refresh, writeTypes }, [join(rootDir, 'server/utils')])

    const p1 = nuxt.callHook('builder:watch', 'change', 'server/utils/a.ts')
    const p2 = nuxt.callHook('builder:watch', 'change', 'server/utils/b.ts')
    const p3 = nuxt.callHook('builder:watch', 'change', 'server/utils/c.ts')

    expect(refresh).toHaveBeenCalledTimes(1)
    resolveFirst({ runtimeChanged: true, typesChanged: true })
    await Promise.all([p1, p2, p3])

    expect(refresh).toHaveBeenCalledTimes(2)
    expect(writeTypes).toHaveBeenCalledTimes(1)
    expect(generateApp).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('retains pending updates across a failed trailing rescan or output update', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'server-auto-imports-retry-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    const nuxtHooks = createHooks<NuxtHooks>()
    const nuxt = {
      options: {
        rootDir,
        srcDir: rootDir,
        dev: true,
        _prepare: false,
      },
      hook: nuxtHooks.hook.bind(nuxtHooks),
      callHook: nuxtHooks.callHook.bind(nuxtHooks),
    } as unknown as Nuxt

    let resolveFirst!: (result: { runtimeChanged: boolean, typesChanged: boolean }) => void
    const first = new Promise<{ runtimeChanged: boolean, typesChanged: boolean }>((resolve) => {
      resolveFirst = resolve
    })
    let refreshCalls = 0
    const refresh = vi.fn(() => {
      refreshCalls++
      if (refreshCalls === 1) {
        return first
      }
      if (refreshCalls === 2) {
        return Promise.reject(new Error('transient scan failure'))
      }
      return Promise.resolve({ runtimeChanged: false, typesChanged: false })
    })
    const writeTypes = vi.fn(async () => {})
    const generateApp = vi.fn()
      .mockRejectedValueOnce(new Error('transient template failure'))
      .mockResolvedValue(undefined)
    nuxt.hook('builder:generateApp', generateApp)

    const nitroHooks = createHooks<{ 'build:reload': () => void }>()
    const reload = vi.fn()
    nitroHooks.hook('build:reload', reload)

    watchServerAutoImports(nuxt, { hooks: nitroHooks as any }, { refresh, writeTypes }, [join(rootDir, 'server/utils')])

    const p1 = nuxt.callHook('builder:watch', 'change', 'server/utils/a.ts')
    const p2 = nuxt.callHook('builder:watch', 'change', 'server/utils/b.ts')
    resolveFirst({ runtimeChanged: true, typesChanged: true })
    await expect(Promise.all([p1, p2])).rejects.toThrow('transient scan failure')

    expect(writeTypes).not.toHaveBeenCalled()
    expect(generateApp).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()

    await expect(nuxt.callHook('builder:watch', 'change', 'server/utils/a.ts')).rejects.toThrow('transient template failure')

    expect(writeTypes).toHaveBeenCalledTimes(1)
    expect(generateApp).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()

    await nuxt.callHook('builder:watch', 'change', 'server/utils/a.ts')

    expect(writeTypes).toHaveBeenCalledTimes(1)
    expect(generateApp).toHaveBeenCalledTimes(2)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not watch outside dev mode or during prepare', async () => {
    for (const opts of [{ dev: false, _prepare: false }, { dev: true, _prepare: true }]) {
      const { writeTypes, generateApp, reload, emit, write } = await createWatcherFixture({
        'server/utils/greeting.ts': 'export const useGreeting = () => \'hello\'',
      }, opts)

      write('server/utils/greeting.ts', 'export const useGreeting = () => \'hello\'\nexport const useAdded = () => \'added\'')
      await emit('change', 'server/utils/greeting.ts')

      expect(writeTypes).not.toHaveBeenCalled()
      expect(generateApp).not.toHaveBeenCalled()
      expect(reload).not.toHaveBeenCalled()
    }
  })

  it('ignores changes outside scanned directories', async () => {
    const { writeTypes, generateApp, reload, emit, write } = await createWatcherFixture({
      'server/utils/greeting.ts': 'export const useGreeting = () => \'hello\'',
    })

    write('server/api/hello.ts', 'export default () => \'hi\'')
    await emit('change', 'server/api/hello.ts')

    expect(writeTypes).not.toHaveBeenCalled()
    expect(generateApp).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })
})
