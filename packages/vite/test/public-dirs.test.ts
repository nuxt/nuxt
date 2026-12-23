import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const rootDir = join(tmpdir(), `nuxt-public-dirs-test-${Date.now()}`)
const publicDir = join(rootDir, 'public')
const layerDir = join(rootDir, 'layer')

let hasNitro = true

vi.mock('@nuxt/kit', async importOriginal => ({
  ...await importOriginal<typeof import('@nuxt/kit')>(),
  tryUseNitro: () => hasNitro
    ? { options: { publicAssets: [{ baseURL: '/', dir: publicDir }] } }
    : undefined,
  tryUseNuxt: () => ({
    options: {
      rootDir,
      alias: {},
      _layers: [
        { cwd: rootDir, config: { rootDir, srcDir: rootDir } },
        { cwd: layerDir, config: { rootDir: layerDir, srcDir: layerDir } },
      ],
    },
  }),
}))

const { PublicDirsPlugin } = await import('../src/plugins/public-dirs')

beforeAll(() => {
  mkdirSync(publicDir, { recursive: true })
  mkdirSync(join(layerDir, 'public'), { recursive: true })
  writeFileSync(join(publicDir, 'logo.svg'), '<svg/>')
  writeFileSync(join(publicDir, 'icon.svg'), '<svg/>')
  writeFileSync(join(layerDir, 'public/layer.svg'), '<svg/>')
})

afterAll(() => {
  rmSync(rootDir, { recursive: true, force: true })
})

describe('PublicDirsPlugin dev transform', () => {
  function transformCSS (baseURL: string, code: string) {
    const plugin = PublicDirsPlugin({ dev: true, baseURL })[0]!
    const transform = typeof plugin.transform === 'function' ? plugin.transform : plugin.transform!.handler
    return (transform as any).call({}, code, '/styles.css').code.toString()
  }

  const code = 'a{background:url(/logo.svg)}b{background:url(/icon.svg)}c{background:url(/logo.svg)}'
  const expected = 'a{background:url(/cdn/logo.svg)}b{background:url(/cdn/icon.svg)}c{background:url(/cdn/logo.svg)}'

  it('prefixes every public asset url with the base URL', () => {
    expect(transformCSS('/cdn', code)).toBe(expected)
  })

  it('does not double up slashes when the base URL has a trailing slash', () => {
    expect(transformCSS('/cdn/', code)).toBe(expected)
  })

  it('only receives css modules with a root-relative url', () => {
    const { filter } = PublicDirsPlugin({ dev: true, baseURL: '/cdn' })[0]!.transform as { filter: { id: RegExp, code: RegExp } }
    expect(filter.id.test('/styles.css')).toBe(true)
    expect(filter.id.test('/app.vue?vue&type=style&index=0&lang.scss')).toBe(true)
    expect(filter.id.test('/app.ts')).toBe(false)
    expect(filter.code.test(code)).toBe(true)
    expect(filter.code.test('a{background:url(./logo.svg)}')).toBe(false)
  })
})

describe('PublicDirsPlugin', () => {
  const plugins = PublicDirsPlugin({})
  const plugin = plugins[1]!
  const resolveId = typeof plugin.resolveId === 'function' ? plugin.resolveId : plugin.resolveId!.handler
  const load = typeof plugin.load === 'function' ? plugin.load : plugin.load!.handler

  it('resolves public asset ids with a `\\0` prefix so Vite skips its fs deny check', () => {
    // see https://github.com/nuxt/nuxt/issues/35107 — Vite 7.3.2+ denies transform of
    // ids containing `.svg`/`?url`/`?raw`/`?inline` unless they start with `\0`
    const resolved = (resolveId as any).call({}, '/logo.svg', undefined, {})
    expect(resolved).toBeTypeOf('string')
    expect(resolved.startsWith('\0')).toBe(true)
    expect(resolved).toBe('\0virtual:public?' + encodeURIComponent('/logo.svg'))
  })

  it('loads the resolved virtual id back into a publicAssetsURL import', () => {
    const id = '\0virtual:public?' + encodeURIComponent('/logo.svg')
    const result = (load as any).call({}, id)
    expect(result).toContain('publicAssetsURL')
    expect(result).toContain(JSON.stringify('/logo.svg'))
  })

  describe('generateBundle', () => {
    const generateBundle = typeof plugin.generateBundle === 'function' ? plugin.generateBundle : plugin.generateBundle!.handler

    it('relativises every public asset url in an emitted stylesheet', () => {
      const bundle = {
        'assets/styles.css': {
          type: 'asset',
          source: 'a{background:url(/logo.svg)}b{background:url(/icon.svg)}c{background:url(/logo.svg)}',
        },
      }
      ;(generateBundle as any).call({}, {}, bundle)
      expect((bundle['assets/styles.css'] as any).source).toBe('a{background:url(../logo.svg)}b{background:url(../icon.svg)}c{background:url(../logo.svg)}')
    })
  })

  describe('renderChunk', () => {
    const renderChunk = typeof plugin.renderChunk === 'function' ? plugin.renderChunk : plugin.renderChunk!.handler
    const chunk = { fileName: 'chunk.js', facadeModuleId: '/app.vue?inline&used' } as any

    function render (code: string) {
      const result = (renderChunk as any).call({}, code, chunk, {}, {})
      return result?.code?.toString() ?? code
    }

    it('only receives chunks with a root-relative css url', () => {
      const { filter } = plugin.renderChunk as { filter?: { code: RegExp } }
      expect(filter?.code.test('const a = "a{background:url(/logo.svg)}"')).toBe(true)
      expect(filter?.code.test('export default 1')).toBe(false)
      expect(filter?.code.test('const a = "a{background:url(./logo.svg)}"')).toBe(false)
    })

    it('rewrites every public asset url in a chunk', () => {
      const code = 'const a = "a{background:url(/logo.svg)}b{background:url(/icon.svg)}c{background:url(/logo.svg)}"'
      const output = render(code)
      expect(output).not.toMatch(/url\(\//)
      expect(output.match(/publicAssetsURL\(/g)).toHaveLength(3)
    })

    it('leaves non-public urls alone', () => {
      const code = 'const a = "a{background:url(/missing.svg)}"'
      expect(render(code)).toBe(code)
    })

    it('only generates sourcemaps when outputOptions.sourcemap is enabled', () => {
      const code = 'const a = "a{background:url(/logo.svg)}"'
      const withoutMap = (renderChunk as any).call({}, code, chunk, { sourcemap: false }, {})
      expect(withoutMap.code.toString()).toContain('publicAssetsURL("/logo.svg")')
      expect(withoutMap.map).toBeNull()
      const withMap = (renderChunk as any).call({}, code, chunk, { sourcemap: true }, {})
      expect(withMap.code.toString()).toBe(withoutMap.code.toString())
      const map = typeof withMap.map === 'string' ? JSON.parse(withMap.map) : withMap.map
      expect(map).not.toBeNull()
      expect(map.mappings.length).toBeGreaterThan(0)
      expect(map.sources).toContain('chunk.js')
    })

    it('uses the quote style of each enclosing string literal', () => {
      const code = [
        'const a = "a{background:url(/logo.svg)}"',
        'const b = \'b{background:url(/icon.svg)}\'',
      ].join('\n')
      const output = render(code)
      expect(output).toContain('"a{background:url(" + publicAssetsURL("/logo.svg") + ")}"')
      expect(output).toContain('\'b{background:url(\' + publicAssetsURL(\'/icon.svg\') + \')}\'')
    })

    function evaluate (code: string) {
      const body = render(code).replace('import { publicAssetsURL } from \'#internal/nuxt/paths\';', '')
      return new Function('publicAssetsURL', `${body}; return a`)((url: string) => `/cdn${url}`)
    }

    it.each([
      ['a double-quoted string containing other quotes', 'const a = "a::before{content:\\"\'`\\"}b{background:url(/logo.svg)}"', 'a::before{content:"\'`"}b{background:url(/cdn/logo.svg)}'],
      ['a single-quoted string containing other quotes', 'const a = \'a::before{content:"`\\\'"}b{background:url(/logo.svg)}\'', 'a::before{content:"`\'"}b{background:url(/cdn/logo.svg)}'],
      ['a template literal containing other quotes', 'const a = `a::before{content:"\'\\`"}b{background:url(/logo.svg)}`', 'a::before{content:"\'`"}b{background:url(/cdn/logo.svg)}'],
      ['a template literal with substitutions', 'const x = "\'"; const a = `a{content:"${x}"}b{background:url(/logo.svg)}${"`"}c{background:url(/icon.svg)}`', 'a{content:"\'"}b{background:url(/cdn/logo.svg)}`c{background:url(/cdn/icon.svg)}'],
    ])('rewrites public asset urls in %s', (_, code, expected) => {
      expect(evaluate(code)).toBe(expected)
    })
  })
})

describe('PublicDirsPlugin without a Nitro instance', () => {
  hasNitro = false
  const [devPlugin] = PublicDirsPlugin({ dev: true, baseURL: '/cdn' })
  const [, plugin] = PublicDirsPlugin({})
  hasNitro = true

  const css = 'a{background:url(/logo.svg)}b{background:url(/layer.svg)}c{background:url(/missing.svg)}'

  it('resolves files in the public directory of every layer', () => {
    const resolveId = typeof plugin!.resolveId === 'function' ? plugin!.resolveId : plugin!.resolveId!.handler
    expect((resolveId as any).call({}, '/logo.svg', undefined, {})).toBe('\0virtual:public?' + encodeURIComponent('/logo.svg'))
    expect((resolveId as any).call({}, '/layer.svg', undefined, {})).toBe('\0virtual:public?' + encodeURIComponent('/layer.svg'))
    expect((resolveId as any).call({}, '/missing.svg', undefined, {})).toBeUndefined()
  })

  it('prefixes public asset urls in css with the base URL in dev', () => {
    const transform = typeof devPlugin!.transform === 'function' ? devPlugin!.transform : devPlugin!.transform!.handler
    expect((transform as any).call({}, css, '/styles.css').code.toString())
      .toBe('a{background:url(/cdn/logo.svg)}b{background:url(/cdn/layer.svg)}c{background:url(/missing.svg)}')
  })

  it('relativises public asset urls in an emitted stylesheet', () => {
    const generateBundle = typeof plugin!.generateBundle === 'function' ? plugin!.generateBundle : plugin!.generateBundle!.handler
    const bundle = { 'assets/styles.css': { type: 'asset', source: css } }
    ;(generateBundle as any).call({}, {}, bundle)
    expect(bundle['assets/styles.css'].source)
      .toBe('a{background:url(../logo.svg)}b{background:url(../layer.svg)}c{background:url(/missing.svg)}')
  })

  it('rewrites public asset urls in inlined styles', () => {
    const renderChunk = typeof plugin!.renderChunk === 'function' ? plugin!.renderChunk : plugin!.renderChunk!.handler
    const chunk = { fileName: 'chunk.js', facadeModuleId: '/app.vue?inline&used' }
    const output = (renderChunk as any).call({}, `const a = "${css}"`, chunk, {}, {}).code.toString()
    expect(output).toContain('url(" + publicAssetsURL("/logo.svg") + ")')
    expect(output).toContain('url(" + publicAssetsURL("/layer.svg") + ")')
    expect(output).toContain('url(/missing.svg)')
  })
})
