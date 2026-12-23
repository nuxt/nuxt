import { matchesGlob } from 'node:path'
import { lstat, mkdir, mkdtemp, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'pathe'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NON_JS_FILE_RE, getLayerNodeModulesExcludePattern, getSsrResolveConditions, linkStaticDist, timePluginHooks, toFsDriverIgnorePatterns, toModulePackageDir, toTranspileNoExternal, withoutWasmConditions } from '../src/utils.ts'

describe('linkStaticDist', () => {
  let rootDir: string
  let publicDir: string
  let dist: string

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'nitro-static-dist-'))
    publicDir = join(rootDir, '.output/public')
    dist = join(rootDir, 'dist')
    await mkdir(publicDir, { recursive: true })
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  it('replaces a dangling link', async () => {
    await symlink(join(rootDir, 'removed'), dist, 'junction')

    await linkStaticDist(rootDir, publicDir)

    expect(resolve(rootDir, await readlink(dist))).toBe(publicDir)
  })

  it('leaves an existing directory untouched', async () => {
    await mkdir(dist)
    await writeFile(join(dist, 'index.html'), '')

    await linkStaticDist(rootDir, publicDir)

    expect((await lstat(dist)).isSymbolicLink()).toBe(false)
    expect(await readdir(dist)).toEqual(['index.html'])
  })
})

describe('getLayerNodeModulesExcludePattern', () => {
  it('falls back to a bare node_modules pattern when no layers live in node_modules', () => {
    const re = getLayerNodeModulesExcludePattern(['/proj/'])
    expect(re.test('/proj/node_modules/anything/x.ts')).toBe(true)
    expect(re.test('/proj/app/x.ts')).toBe(false)
    expect(re.test('/work/node_modules-repro/server/api/x.ts')).toBe(false)
  })

  it('does not exclude files belonging to a flat-installed layer', () => {
    const re = getLayerNodeModulesExcludePattern(['/proj/node_modules/foo/'])
    expect(re.test('/proj/node_modules/foo/server/api/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/other/x.ts')).toBe(true)
    expect(re.test('/proj/node_modules/foo-utils/x.ts')).toBe(true)
    expect(re.test('/proj/my_node_modules/foo-utils/x.ts')).toBe(false)
  })

  it('does not exclude files belonging to layers nested inside another layer (npm)', () => {
    const re = getLayerNodeModulesExcludePattern([
      '/proj/node_modules/a/',
      '/proj/node_modules/a/node_modules/b/',
    ])
    expect(re.test('/proj/node_modules/a/server/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/a/node_modules/b/server/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/a/node_modules/other/x.ts')).toBe(true)
    expect(re.test('/proj/node_modules/other/x.ts')).toBe(true)
  })

  it('does not exclude files belonging to a layer installed via pnpm', () => {
    const re = getLayerNodeModulesExcludePattern([
      '/proj/node_modules/.pnpm/foo@1/node_modules/foo/',
    ])
    expect(re.test('/proj/node_modules/.pnpm/foo@1/node_modules/foo/server/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/.pnpm/other@1/node_modules/other/x.ts')).toBe(true)
    expect(re.test('/proj/node_modules/other/x.ts')).toBe(true)
  })

  it('protects every node_modules boundary in a pnpm layer path', () => {
    const re = getLayerNodeModulesExcludePattern([
      '/proj/node_modules/.pnpm/foo@1/node_modules/foo/',
    ])
    expect(re.source).toContain('.pnpm')
  })

  it('handles multiple pnpm-installed layers', () => {
    const re = getLayerNodeModulesExcludePattern([
      '/proj/node_modules/.pnpm/foo@1/node_modules/foo/',
      '/proj/node_modules/.pnpm/bar@1/node_modules/bar/',
    ])
    expect(re.test('/proj/node_modules/.pnpm/foo@1/node_modules/foo/server/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/.pnpm/bar@1/node_modules/bar/server/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/.pnpm/baz@1/node_modules/baz/x.ts')).toBe(true)
  })

  it('escapes regex metacharacters in package names', () => {
    const re = getLayerNodeModulesExcludePattern(['/proj/node_modules/@scope/foo.bar/'])
    expect(re.test('/proj/node_modules/@scope/foo.bar/server/x.ts')).toBe(false)
    expect(re.test('/proj/node_modules/@scope/fooxbar/server/x.ts')).toBe(true)
  })

  it('strips a trailing slash on the layer root before walking', () => {
    const withSlash = getLayerNodeModulesExcludePattern(['/proj/node_modules/foo/'])
    const withoutSlash = getLayerNodeModulesExcludePattern(['/proj/node_modules/foo'])
    expect(withSlash.source).toBe(withoutSlash.source)
  })
})

describe('toFsDriverIgnorePatterns', () => {
  it('matches slashless patterns at any depth', () => {
    expect(toFsDriverIgnorePatterns(['*.log', 'node_modules'])).toEqual(['**/*.log', '**/node_modules'])
    expect(matchesGlob('nested/file.log', '**/*.log')).toBe(true)
  })

  it('keeps patterns containing a slash anchored to the mount base', () => {
    expect(toFsDriverIgnorePatterns(['app/middleware/*.js', '**/*.spec.ts'])).toEqual(['app/middleware/*.js', '**/*.spec.ts'])
    expect(matchesGlob('nested/app/middleware/x.js', 'app/middleware/*.js')).toBe(false)
  })

  it('strips the leading and trailing slashes of anchored and directory-only patterns', () => {
    expect(toFsDriverIgnorePatterns(['/vendor', 'build/', '/packages/a/'])).toEqual(['vendor', '**/build', 'packages/a'])
    expect(matchesGlob('nested/vendor', 'vendor')).toBe(false)
  })

  it('drops patterns resolved outside the mount base', () => {
    expect(toFsDriverIgnorePatterns(['../.nuxt', '..', '.nuxt'])).toEqual(['**/.nuxt'])
  })

  it('drops patterns a negated pattern would re-include', () => {
    expect(toFsDriverIgnorePatterns(['app/middleware/foo/*.js', '!app/middleware/foo/bar.js'])).toEqual([])
    expect(toFsDriverIgnorePatterns(['*.log', '!important.log'])).toEqual([])
    expect(toFsDriverIgnorePatterns(['*.log', '**/.output', '!important.log'])).toEqual(['**/.output'])
  })

  it('drops a pattern re-included by a more general negated pattern', () => {
    expect(toFsDriverIgnorePatterns(['app/middleware/foo/bar.js', '!app/middleware/foo/*.js'])).toEqual([])
    expect(toFsDriverIgnorePatterns(['app/middleware/foo/bar.js', '!**/*.js'])).toEqual([])
  })

  it('keeps a pattern declared after the negated pattern it overlaps', () => {
    expect(toFsDriverIgnorePatterns(['!important.log', '*.log'])).toEqual(['**/*.log'])
    expect(toFsDriverIgnorePatterns(['*.log', '!important.log', '**/*.log'])).toEqual(['**/*.log'])
  })
})

describe('toModulePackageDir', () => {
  it('recovers the package directory of a pnpm-installed module', () => {
    expect(toModulePackageDir(
      '/proj/node_modules/.pnpm/nuxt-proxy@0.4.1/node_modules/',
      '/proj/node_modules/.pnpm/nuxt-proxy@0.4.1/node_modules/nuxt-proxy/dist',
    )).toBe('/proj/node_modules/.pnpm/nuxt-proxy@0.4.1/node_modules/nuxt-proxy')
  })

  it('keeps the scope of a scoped package', () => {
    expect(toModulePackageDir(
      '/proj/node_modules/',
      '/proj/node_modules/@nuxtjs/color-mode/dist',
    )).toBe('/proj/node_modules/@nuxtjs/color-mode')
  })

  it('leaves an in-project module directory alone', () => {
    expect(toModulePackageDir('/proj/modules/local', '/proj/modules/local')).toBe('/proj/modules/local')
  })

  it('takes the package from the entry path when the module resolved through a symlink', () => {
    expect(toModulePackageDir(
      '/proj/node_modules/.pnpm/nuxt-proxy@0.4.1/node_modules/',
      '/proj/test/fixtures/app/node_modules/nuxt-proxy/dist',
    )).toBe('/proj/test/fixtures/app/node_modules/nuxt-proxy')
  })

  it('names the package from a bare module specifier', () => {
    expect(toModulePackageDir(
      '/proj/node_modules/.pnpm/nuxt-proxy@0.4.1/node_modules/',
      'nuxt-proxy',
    )).toBe('/proj/node_modules/.pnpm/nuxt-proxy@0.4.1/node_modules/nuxt-proxy')
    expect(toModulePackageDir('/proj/node_modules/', '@nuxt/telemetry')).toBe('/proj/node_modules/@nuxt/telemetry')
  })

  it('falls back to the entry for an absolute entry outside any node_modules', () => {
    // never the bare `node_modules` it resolved from: as a prefix that would take in
    // every other package installed beside the module
    expect(toModulePackageDir('/proj/node_modules/', '/elsewhere/dist')).toBe('/elsewhere/dist')
  })
})

describe('toTranspileNoExternal', () => {
  it('leaves a package name as a string', () => {
    expect(toTranspileNoExternal('@nuxt/image')).toBe('@nuxt/image')
  })

  it('matches the files of an absolute directory', () => {
    const re = toTranspileNoExternal('/code/nuxt/image') as RegExp
    expect(re.test('/code/nuxt/image/src/runtime/server/routes/_ipx.ts')).toBe(true)
    expect(re.test('/code/nuxt/image/src/node_modules_helper.ts')).toBe(true)
  })

  it('does not match dependencies installed beneath an absolute directory', () => {
    const re = toTranspileNoExternal('/code/nuxt/image') as RegExp
    expect(re.test('/code/nuxt/image/node_modules/.pnpm/sharp@0.34.5/node_modules/sharp/lib/index.js')).toBe(false)
    expect(re.test('/code/nuxt/image/playground/node_modules/ipx/dist/index.mjs')).toBe(false)
    expect(re.test('/code/nuxt/image/node_modules/sharp/lib/index.js')).toBe(false)
  })

  it('does not match siblings that share a name prefix with an absolute directory', () => {
    for (const entry of ['/x/node_modules/my-layer', '/x/node_modules/my-layer/']) {
      const re = toTranspileNoExternal(entry) as RegExp
      expect(re.test('/x/node_modules/my-layer/server/api/hello.ts')).toBe(true)
      expect(re.test('/x/node_modules/my-layer-utils/dist/index.mjs')).toBe(false)
    }
  })

  it('matches an absolute file entry', () => {
    const re = toTranspileNoExternal('/code/nuxt/image/src/module.ts') as RegExp
    expect(re.test('/code/nuxt/image/src/module.ts')).toBe(true)
    expect(re.test('/code/nuxt/image/src/module.tsx')).toBe(false)
  })

  it('matches windows paths with either separator', () => {
    const re = toTranspileNoExternal('C:\\code\\nuxt\\image') as RegExp
    expect(re.test('C:\\code\\nuxt\\image\\src\\runtime\\server\\routes\\_ipx.ts')).toBe(true)
    expect(re.test('C:/code/nuxt/image/src/runtime/server/routes/_ipx.ts')).toBe(true)
    expect(re.test('C:\\code\\nuxt\\image\\node_modules\\sharp\\lib\\index.js')).toBe(false)
  })
})

describe('NON_JS_FILE_RE', () => {
  it('matches resolved files Node cannot import as they are', () => {
    for (const path of [
      '/proj/node_modules/spdx-license-list/spdx-simple.json',
      '/proj/node_modules/pkg/templates/note.txt',
      'C:\\proj\\node_modules\\pkg\\data.json',
      'C:/proj/node_modules/pkg/data.json',
    ]) {
      expect(NON_JS_FILE_RE.test(path), path).toBe(true)
    }
  })

  it('leaves JavaScript, native addons, WebAssembly and bare specifiers alone', () => {
    for (const id of [
      '/proj/node_modules/pkg/dist/index.mjs',
      '/proj/node_modules/pkg/dist/index.cjs',
      '/proj/node_modules/pkg/index.js',
      '/proj/node_modules/pkg/build/Release/addon.node',
      '/proj/node_modules/pkg/dist/module.wasm',
      '/proj/node_modules/pkg.json/bin/cli',
      'C:\\proj\\node_modules\\pkg\\index.js',
      'spdx-license-list/spdx-simple.json',
      'lodash.merge',
    ]) {
      expect(NON_JS_FILE_RE.test(id), id).toBe(false)
    }
  })
})

describe('getSsrResolveConditions', () => {
  it('merges conditions without duplicates', () => {
    expect(getSsrResolveConditions(['custom', 'node'], ['development', 'node', 'import'])).toEqual(['custom', 'node', 'development', 'import'])
  })

  it('keeps conditions set explicitly', () => {
    expect(getSsrResolveConditions(['custom', 'wasm'], withoutWasmConditions(['production', 'wasm', 'unwasm', 'node']))).toEqual(['custom', 'wasm', 'production', 'node', 'import'])
  })
})

describe('withoutWasmConditions', () => {
  it('leaves out the conditions only Nitro\'s unwasm plugin can honour', () => {
    expect(withoutWasmConditions(['production', 'wasm', 'unwasm', 'node'])).toEqual(['production', 'node'])
    expect(withoutWasmConditions(['workerd', 'wasm', 'unwasm'])).toEqual(['workerd'])
    expect(withoutWasmConditions(undefined)).toBeUndefined()
  })
})

describe('timePluginHooks', () => {
  it('times function hooks and `{ filter, handler }` hooks with the plugin context', () => {
    const recorded: unknown[] = []
    const perf = {
      timeBundlerHook: (name: string, hook: string, ctx: unknown, run: (ctx: unknown) => unknown) => {
        recorded.push([name, hook, ctx])
        return run(ctx)
      },
    }
    const filter = { id: /\.ts$/ }
    const transform = Object.freeze({ filter, order: 'pre', handler (this: { suffix: string }, code: string) { return code + this.suffix } })
    const plugin = { name: 'a', resolveId (this: { suffix: string }, id: string) { return id + this.suffix }, transform }
    const unnamed = { load: () => 'unnamed' }
    const frozen = Object.freeze({ name: 'frozen', load: () => 'frozen' })
    const { load: unnamedLoad } = unnamed
    const { load: frozenLoad } = frozen

    timePluginHooks(perf as any, [plugin, null, unnamed, frozen, { name: 'b', load: { filter } }])

    const ctx = { suffix: '!' }
    expect(plugin.resolveId.call(ctx, 'id')).toBe('id!')
    expect(plugin.transform.handler.call(ctx, 'code')).toBe('code!')
    expect(plugin.transform).toMatchObject({ filter, order: 'pre' })
    expect(unnamed.load).toBe(unnamedLoad)
    expect(frozen.load).toBe(frozenLoad)
    expect(recorded).toEqual([['nitro:a', 'resolveId', ctx], ['nitro:a', 'transform', ctx]])
  })
})
