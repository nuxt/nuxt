import { matchesGlob } from 'node:path'
import { lstat, mkdir, mkdtemp, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'pathe'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getLayerNodeModulesExcludePattern, isNuxtDistId, linkStaticDist, resolveNitroCommand, timePluginHooks, toFsDriverIgnorePatterns, toTranspileNoExternal } from '../src/utils.ts'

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
  const base = '/app'

  it('matches slashless patterns at any depth, and a file by name alone', () => {
    expect(toFsDriverIgnorePatterns(['*.log', 'node_modules'], base)).toEqual(['**/*.log', '**/node_modules'])
    expect(matchesGlob('/app/nested/file.log', '**/*.log')).toBe(true)
    expect(matchesGlob('file.log', '**/*.log')).toBe(true)
  })

  it('resolves patterns containing a slash against the mount base', () => {
    expect(toFsDriverIgnorePatterns(['app/middleware/*.js', '**/*.spec.ts'], base)).toEqual(['/app/app/middleware/*.js', '**/*.spec.ts'])
    expect(matchesGlob('/app/nested/app/middleware/x.js', '/app/app/middleware/*.js')).toBe(false)
  })

  it('strips the leading and trailing slashes of anchored and directory-only patterns', () => {
    expect(toFsDriverIgnorePatterns(['/vendor', 'build/', '/packages/a/'], base)).toEqual(['/app/vendor', '**/build', '/app/packages/a'])
    expect(matchesGlob('/app/nested/packages/a', '/app/packages/a')).toBe(false)
  })

  it('drops patterns resolved outside the mount base', () => {
    expect(toFsDriverIgnorePatterns(['../.nuxt', '..', '.nuxt'], base)).toEqual(['**/.nuxt'])
  })

  it('drops patterns a negated pattern would re-include', () => {
    expect(toFsDriverIgnorePatterns(['app/middleware/foo/*.js', '!app/middleware/foo/bar.js'], base)).toEqual([])
    expect(toFsDriverIgnorePatterns(['*.log', '!important.log'], base)).toEqual([])
    expect(toFsDriverIgnorePatterns(['*.log', '**/.output', '!important.log'], base)).toEqual(['**/.output'])
  })

  it('drops a pattern re-included by a more general negated pattern', () => {
    expect(toFsDriverIgnorePatterns(['app/middleware/foo/bar.js', '!app/middleware/foo/*.js'], base)).toEqual([])
    expect(toFsDriverIgnorePatterns(['app/middleware/foo/bar.js', '!**/*.js'], base)).toEqual([])
  })

  it('keeps a pattern declared after the negated pattern it overlaps', () => {
    expect(toFsDriverIgnorePatterns(['!important.log', '*.log'], base)).toEqual(['**/*.log'])
    expect(toFsDriverIgnorePatterns(['*.log', '!important.log', '**/*.log'], base)).toEqual(['**/*.log'])
  })
})

describe('resolveNitroCommand', () => {
  const options = { baseURL: '/', output: { dir: '/proj/.output', serverDir: '/proj/.output/server', publicDir: '/proj/.output/public' } }

  it('resolves placeholders relative to the output directory', () => {
    expect(resolveNitroCommand('node {{ output.serverDir }}/index.mjs', options)).toBe('node server/index.mjs')
    expect(resolveNitroCommand('npx serve {{output.publicDir}}', options)).toBe('npx serve public')
    expect(resolveNitroCommand('npx serve {{ output.dir }}', options)).toBe('npx serve .')
  })

  it('returns commands without placeholders unchanged', () => {
    expect(resolveNitroCommand('node ./server/index.mjs', options)).toBe('node ./server/index.mjs')
    expect(resolveNitroCommand(undefined, options)).toBeUndefined()
  })

  it('leaves the key in place for an unknown placeholder', () => {
    expect(resolveNitroCommand('node {{ output.missing }}/index.mjs', options)).toBe('node output.missing/index.mjs')
  })
})

describe('isNuxtDistId', () => {
  it('does not match other packages', () => {
    expect(isNuxtDistId('/proj/node_modules/@scope/nuxt/dist/index.js')).toBe(false)
    expect(isNuxtDistId('D:\\proj\\node_modules\\my-nuxt\\dist\\index.js')).toBe(false)
    expect(isNuxtDistId('/proj/node_modules/nuxt/package.json')).toBe(false)
    expect(isNuxtDistId('nuxt/internal/renderer')).toBe(false)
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
