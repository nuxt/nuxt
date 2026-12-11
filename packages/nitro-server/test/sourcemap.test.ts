import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { join, resolve } from 'pathe'
import { rolldown } from 'rolldown'
import { describe, expect, it, onTestFinished } from 'vitest'
import { decode, encode } from '@jridgewell/sourcemap-codec'
import type { SourceMapSegment } from '@jridgewell/sourcemap-codec'
import { buildNuxt, loadNuxt } from '@nuxt/kit'
import { applyEdits, ssrSourcemapPlugin } from '../src/sourcemap.ts'

function edit (code: string, target: string, content: string) {
  const start = code.indexOf(target)
  return { start, end: start + target.length, content }
}

describe('applyEdits', () => {
  const code = 'const a = "X", b = 1;\nfoo("X", bar);\nbaz();'
  const segments: SourceMapSegment[][] = [
    [[0, 0, 0, 0], [6, 0, 0, 6], [10, 0, 0, 10], [12, 0, 0, 14], [15, 0, 0, 18], [19, 0, 0, 22]],
    [[0, 0, 1, 0], [4, 0, 1, 4], [5, 0, 1, 5], [9, 0, 1, 9]],
    [[0, 0, 2, 0]],
  ]

  it('shifts segments after a single-line replacement', () => {
    const result = applyEdits(code, encode(segments), [edit(code, '"X"', '{x:1}')])
    expect(result.code).toBe('const a = {x:1}, b = 1;\nfoo("X", bar);\nbaz();')
    expect(decode(result.mappings)).toEqual([
      [[0, 0, 0, 0], [6, 0, 0, 6], [10, 0, 0, 10], [15, 0, 0, 14], [17, 0, 0, 18], [21, 0, 0, 22]],
      segments[1],
      segments[2],
    ])
  })

  it('maps the lines added by a multi-line replacement to the replaced position', () => {
    const target = edit(code, '("X"', '')
    const result = applyEdits(code, encode(segments), [{ start: target.start + 1, end: target.start + 4, content: '[\n1,\n22]' }])
    expect(result.code).toBe('const a = "X", b = 1;\nfoo([\n1,\n22], bar);\nbaz();')
    expect(decode(result.mappings)).toEqual([
      segments[0],
      [[0, 0, 1, 0], [4, 0, 1, 4]],
      [[0, 0, 1, 4]],
      [[0, 0, 1, 4], [3, 0, 1, 5], [5, 0, 1, 9]],
      segments[2],
    ])
  })

  it('applies several edits on one line', () => {
    const line = 'x("A","B",y)'
    const map = encode([[[0, 0, 0, 0], [2, 0, 0, 2], [6, 0, 0, 6], [10, 0, 0, 10]]])
    const result = applyEdits(line, map, [edit(line, '"A"', '1'), edit(line, '"B"', '22\n3')])
    expect(result.code).toBe('x(1,22\n3,y)')
    expect(decode(result.mappings)).toEqual([[[0, 0, 0, 0], [2, 0, 0, 2], [4, 0, 0, 6]], [[0, 0, 0, 6], [2, 0, 0, 10]]])
  })

  it('maps the code after a replaced range to the last segment inside it', () => {
    const source = 'a("XYZ");'
    const map = encode([[[0, 0, 0, 0], [3, 1, 5, 7, 2]]])
    const result = applyEdits(source, map, [edit(source, '"XYZ"', '1')])
    expect(result.code).toBe('a(1);')
    expect(decode(result.mappings)).toEqual([[[0, 0, 0, 0], [3, 1, 5, 7, 2]]])

    const bounded = applyEdits(source, encode([[[0, 0, 0, 0], [3, 1, 5, 7, 2], [7, 0, 0, 7]]]), [edit(source, '"XYZ"', '1')])
    expect(decode(bounded.mappings)).toEqual([[[0, 0, 0, 0], [3, 0, 0, 7]]])
  })

  it('keeps later lines intact when a replacement drops the last segment of a line', () => {
    const source = 'x = "XYZ"\nb();\nc();'
    const map: SourceMapSegment[][] = [
      [[0, 0, 0, 0], [6, 1, 5, 7, 2]],
      [[0], [1, 1, 6, 0]],
      [[0, 2, 1, 1, 3]],
    ]
    const result = applyEdits(source, encode(map), [edit(source, '"XYZ"', '1')])
    expect(result.code).toBe('x = 1\nb();\nc();')
    expect(decode(result.mappings)).toEqual([[[0, 0, 0, 0]], map[1], map[2]])
  })

  it('edits code without a map', () => {
    expect(applyEdits('a("X")', undefined, [edit('a("X")', '"X"', '1')])).toEqual({ code: 'a(1)', mappings: undefined })
  })
})

describe('ssrSourcemapPlugin', () => {
  it('loads sidecar maps for pre-built SSR chunks and strips the trailing sourceMappingURL comment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-ssr-sourcemap-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))

    const buildDir = join(root, '.nuxt')
    const ssrChunk = join(buildDir, 'vite/services/ssr/server.mjs')
    const distChunk = join(buildDir, 'dist/server/server.mjs')
    const noMapChunk = join(buildDir, 'vite/services/ssr/no-map.mjs')
    const outsideChunk = join(root, 'outside.mjs')
    const mapJson = JSON.stringify({ version: 3, sources: ['../../../app.ts'], names: [], mappings: 'AAAA' })

    await mkdir(join(buildDir, 'vite/services/ssr'), { recursive: true })
    await mkdir(join(buildDir, 'dist/server'), { recursive: true })
    await writeFile(ssrChunk, 'export const a = 1\n//# sourceMappingURL=server.mjs.map\n')
    await writeFile(`${ssrChunk}.map`, mapJson)
    await writeFile(distChunk, 'export const b = 2\n')
    await writeFile(`${distChunk}.map`, mapJson)
    await writeFile(noMapChunk, 'export const c = 3\n')
    await writeFile(outsideChunk, 'export const d = 4\n')
    await writeFile(`${outsideChunk}.map`, mapJson)

    const plugin = ssrSourcemapPlugin([join(buildDir, 'vite/services'), join(buildDir, 'dist/server')])

    expect(plugin.load.filter.id.test(ssrChunk)).toBe(true)
    expect(plugin.load.filter.id.test(distChunk)).toBe(true)
    expect(plugin.load.filter.id.test(outsideChunk)).toBe(false)
    expect(plugin.load.filter.id.test(`${ssrChunk}?raw`)).toBe(false)

    expect(await plugin.load.handler(ssrChunk)).toEqual({ code: 'export const a = 1', map: mapJson })
    expect(await plugin.load.handler(distChunk)).toEqual({ code: 'export const b = 2\n', map: mapJson })
    expect(await plugin.load.handler(noMapChunk)).toBeUndefined()
    expect(await plugin.load.handler(`${ssrChunk}?raw`)).toBeUndefined()
    expect(await plugin.load.handler(join(buildDir, 'vite/services/../../../outside.mjs'))).toBeUndefined()
  })

  it('matches chunks accessed through the realpath of a symlinked buildDir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-ssr-sourcemap-link-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))

    const realBuildDir = join(root, 'real/.nuxt')
    const linkBuildDir = join(root, 'link/.nuxt')
    await mkdir(join(realBuildDir, 'vite/services/ssr'), { recursive: true })
    await mkdir(join(root, 'link'), { recursive: true })
    await symlink(realBuildDir, linkBuildDir, 'junction')

    const realChunk = join(realBuildDir, 'vite/services/ssr/entry.mjs')
    const mapJson = JSON.stringify({ version: 3, sources: ['../../../app.ts'], names: [], mappings: 'AAAA' })
    await writeFile(realChunk, 'export const x = 1\n//# sourceMappingURL=entry.mjs.map\n')
    await writeFile(`${realChunk}.map`, mapJson)

    const plugin = ssrSourcemapPlugin([join(linkBuildDir, 'vite/services')])
    expect(plugin.load.filter.id.test(realChunk)).toBe(true)
    expect(await plugin.load.handler(realChunk)).toEqual({ code: 'export const x = 1', map: mapJson })
  })

  it('chains pre-built SSR source maps through rolldown', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-ssr-sourcemap-chain-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))

    const buildDir = join(root, 'node_modules/.cache/nuxt/.nuxt')
    const ssrDir = join(buildDir, 'vite/services/ssr')
    await mkdir(join(root, 'app'), { recursive: true })
    await mkdir(ssrDir, { recursive: true })

    const sourceFile = join(root, 'app/boom.ts')
    await writeFile(sourceFile, 'export function boom () {\n  throw new Error("boom")\n}\n')

    const pass1 = await rolldown({ input: sourceFile })
    await pass1.write({ dir: ssrDir, entryFileNames: 'server.mjs', format: 'esm', sourcemap: true })
    await pass1.close()

    const outDir = join(root, '.output/server/_ssr')
    const pass2 = await rolldown({
      input: join(ssrDir, 'server.mjs'),
      plugins: [ssrSourcemapPlugin([join(buildDir, 'vite/services')])],
    })
    await pass2.write({ dir: outDir, entryFileNames: 'entry.mjs', format: 'esm', sourcemap: true })
    await pass2.close()

    const outMap = JSON.parse(await readFile(join(outDir, 'entry.mjs.map'), 'utf8')) as { sources: string[], mappings: string }
    expect(outMap.mappings.length).toBeGreaterThan(0)
    expect(outMap.sources.map(source => resolve(outDir, source))).toContain(sourceFile)
  })

  it('preserves app source maps in a production Nitro v3 build so stack traces point at source files', { timeout: 60_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-v3-prod-sourcemap-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))

    await mkdir(join(root, 'app/composables'), { recursive: true })
    await writeFile(join(root, 'app/composables/boom.ts'), [
      'export function captureStack () {',
      '  const err = new Error("V3_SOURCEMAP_TEST")',
      '  return err.stack || ""',
      '}',
    ].join('\n'))
    await writeFile(join(root, 'app/app.vue'), [
      '<script setup lang="ts">',
      'import { captureStack } from "./composables/boom"',
      'const stack = captureStack()',
      '</script>',
      '<template>',
      '  <pre>{{ stack }}</pre>',
      '</template>',
    ].join('\n'))

    const repoNodeModules = resolve(import.meta.dirname, '../../../node_modules')
    await mkdir(join(root, 'node_modules'), { recursive: true })
    await symlink(join(repoNodeModules, 'nuxt'), join(root, 'node_modules/nuxt'), 'junction')
    await symlink(join(repoNodeModules, 'vue'), join(root, 'node_modules/vue'), 'junction')

    const buildDir = join(root, 'node_modules/.cache/nuxt/.nuxt')
    const outputDir = join(root, '.output')

    const nuxt = await loadNuxt({
      cwd: root,
      dev: false,
      overrides: {
        buildDir,
        modulesDir: [repoNodeModules],
        pages: false,
        devtools: { enabled: false },
        telemetry: false,
        _nitroMajor: 3,
        sourcemap: { server: true, client: false },
        nitro: {
          preset: 'standard',
          output: { dir: outputDir },
        },
        compatibilityDate: 'latest',
      },
    })
    try {
      await buildNuxt(nuxt)
    } finally {
      await nuxt.close()
    }

    const serverOutDir = join(outputDir, 'server')
    const mapFiles = (await readdir(serverOutDir, { recursive: true })).filter(file => file.endsWith('.map'))
    expect(mapFiles.length).toBeGreaterThan(0)

    const maps = await Promise.all(mapFiles.map(async file => ({
      file,
      map: JSON.parse(await readFile(join(serverOutDir, file), 'utf8')) as { sources: string[], mappings: string },
    })))
    const appMaps = maps.filter(({ map }) => map.sources.some(source => source.includes('app/composables/boom.ts')))
    expect(appMaps.length).toBeGreaterThan(0)
    for (const { map } of appMaps) {
      expect(map.mappings.length).toBeGreaterThan(0)
      expect(map.sources.some(source => source.includes('app/app.vue'))).toBe(true)
      expect(map.sources.some(source => source.includes('vite/services/ssr/server.mjs'))).toBe(false)
    }

    const entryUrl = pathToFileURL(join(outputDir, 'server/index.mjs')).href
    const html = execFileSync(process.execPath, [
      '--enable-source-maps',
      '--input-type=module',
      '-e',
      'const { default: server } = await import(process.argv[1]); const res = await server.fetch(new Request("http://127.0.0.1/")); process.stdout.write(await res.text())',
      entryUrl,
    ], { encoding: 'utf8' })

    expect(html).toContain('V3_SOURCEMAP_TEST')
    expect(html).toMatch(/at captureStack \([^)]*app[\\/]composables[\\/]boom\.ts:\d+:\d+\)/)
    expect(html).toMatch(/at setup \([^)]*app[\\/]app\.vue:3:\d+\)/)
  })
})
