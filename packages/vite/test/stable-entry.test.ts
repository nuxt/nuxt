import { createHash } from 'node:crypto'
import { readFile, readdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { join } from 'pathe'
import { build as viteBuild } from 'vite'
import type { Plugin } from 'vite'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import { setBuildOutput } from '@nuxt/kit'

import { StableEntryPlugin } from '../src/plugins/stable-entry.ts'
import { buildFixture, writeFiles } from './utils.ts'

const tmpDir = fileURLToPath(new URL('./.tmp/stable-entry', import.meta.url))

function createAppFiles (options: { extraPages: number, sharedVersion: number, color: string }) {
  const files: Record<string, string> = {
    'app/app.vue': '<template><div><NuxtPage /></div></template>',
    'app/pages/index.vue': [
      '<script setup>',
      'const Lazy = defineAsyncComponent(() => import(\'../components/Lazy.vue\'))',
      '</script>',
      '',
      '<template><div><Lazy /></div></template>',
    ].join('\n'),
    'app/components/Lazy.vue': [
      '<script setup>',
      'const Nested = defineAsyncComponent(() => import(\'./Nested.vue\'))',
      '</script>',
      '',
      '<template><div><Nested /></div></template>',
    ].join('\n'),
    'app/components/Nested.vue': [
      '<script setup>',
      'const count = useState(\'count\', () => 0)',
      '</script>',
      '',
      '<template><p>{{ count }}</p></template>',
    ].join('\n'),
    'app/plugins/shared.ts': [
      'import { sharedValue } from \'../utils/shared\'',
      '',
      'export default defineNuxtPlugin(() => ({ provide: { sharedValue, entryMarker: \'entry-chunk\' } }))',
    ].join('\n'),
    'app/utils/shared.ts': `export const sharedValue = ${JSON.stringify(`shared ${options.sharedVersion}`)}`,
    'app/assets/global.css': `body { color: ${options.color} }`,
  }
  for (let i = 0; i < options.extraPages; i++) {
    files[`app/pages/extra-${i}.vue`] = `<template><p>extra ${i}</p></template>`
  }
  return files
}

const buildConfig: NuxtConfig = {
  css: ['~/assets/global.css'],
  vite: {
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: 'shared', test: /[\\/]utils[\\/]shared\.ts$/ }],
          },
        },
      },
    },
  },
}

async function build (options: { extraPages: number, sharedVersion: number, color: string }) {
  await writeFiles(tmpDir, createAppFiles(options))
  let buildAssetsDir = ''
  await buildFixture(tmpDir, { ssr: true, ...buildConfig }, (nuxt) => { buildAssetsDir = nuxt.options.app.buildAssetsDir })

  const dir = join(tmpDir, '.output/public', buildAssetsDir.replace(/^\/+/, ''))
  const chunks: Record<string, string> = {}
  const contents: Record<string, string> = {}
  const stylesheets: string[] = []
  let importsEntrySpecifier = false
  for (const file of await readdir(dir)) {
    if (file.endsWith('.css')) { stylesheets.push(file) }
    if (!file.endsWith('.js')) { continue }
    const code = await readFile(join(dir, file), 'utf8')
    importsEntrySpecifier ||= code.includes('"#entry"')
    chunks[file] = createHash('sha256').update(code).digest('hex')
    contents[file] = code
  }
  return { chunks, contents, stylesheets, importsEntrySpecifier }
}

async function compile (version: number, overrides: Partial<Plugin> = {}) {
  const root = join(tmpDir, 'multi-input')
  await writeFiles(root, {
    'index.html': '<!doctype html><html><head><script type="module" src="./entry.js"></script></head><body></body></html>',
    'style.css': `body { color: ${version === 1 ? 'red' : 'blue'}; }`,
    'entry.js': `import './style.css'; export const value = ${JSON.stringify(`version ${version}`)}; console.log(value);`,
    'other.js': 'import { value } from "./entry.js"; export const read = () => value;',
    'host.js': 'export const load = () => import("./other.js");',
  })
  const nuxt = {
    buildOutputs: {},
    options: {
      dev: false,
      experimental: { entryImportMap: true },
      app: { buildAssetsDir: '/_nuxt/' },
    },
  } as unknown as Nuxt
  const result = await viteBuild({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [{ ...StableEntryPlugin(nuxt), ...overrides }],
    build: {
      write: false,
      minify: false,
      target: 'esnext',
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: {
          index: join(root, 'index.html'),
          entry: join(root, 'entry.js'),
          other: join(root, 'other.js'),
          host: join(root, 'host.js'),
        },
        preserveEntrySignatures: 'strict',
        output: {
          entryFileNames: '_nuxt/[name].[hash].js',
          chunkFileNames: '_nuxt/[name].[hash].js',
          assetFileNames: '_nuxt/[name].[hash][extname]',
        },
      },
    },
  })
  const { output } = (Array.isArray(result) ? result[0]! : result) as {
    output: Array<
      | { type: 'chunk', name: string, fileName: string, code: string }
      | { type: 'asset', fileName: string, source: string | Uint8Array }
    >
  }
  return { output, entryChunkOutput: await nuxt.buildOutputs.entryChunkName() }
}

describe('stable entry', () => {
  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('keeps HTML entry tags while stabilizing preloads for dynamically imported JS entries', async () => {
    const before = await compile(1)
    const after = await compile(2)

    const beforeChunks = before.output.filter(item => item.type === 'chunk')
    const afterChunks = after.output.filter(item => item.type === 'chunk')
    const beforeAssets = before.output.filter(item => item.type === 'asset')
    const beforeEntry = beforeChunks.find(chunk => chunk.name === 'entry')!
    const afterEntry = afterChunks.find(chunk => chunk.name === 'entry')!
    const beforeCss = beforeAssets.find(asset => asset.fileName.endsWith('.css'))!
    const html = beforeAssets.find(asset => asset.fileName === 'index.html')!

    expect(beforeEntry.fileName).not.toBe(afterEntry.fileName)
    expect(before.entryChunkOutput).toBe(`export const entryFileName = ${JSON.stringify(beforeEntry.fileName.slice('_nuxt/'.length))}`)
    expect(String(html.source)).toContain(`src="/${beforeEntry.fileName}"`)
    expect(String(html.source)).toContain(`href="/${beforeCss.fileName}"`)
    expect(beforeChunks.find(chunk => chunk.name === 'other')!.code).toContain('#entry')

    const collisions = beforeChunks.filter((chunk) => {
      const next = afterChunks.find(candidate => candidate.fileName === chunk.fileName)
      return next && next.code !== chunk.code
    })
    expect(collisions.map(chunk => chunk.name)).toEqual([])
  })

  it('includes the preload list format in the hash of chunks with dynamic imports', async () => {
    const unversioned = await compile(1, { augmentChunkHash: undefined })
    const versioned = await compile(1)
    const fileName = ({ output }: typeof versioned, name: string) => output.find(item => item.type === 'chunk' && item.name === name)!.fileName

    expect(fileName(versioned, 'host')).not.toBe(fileName(unversioned, 'host'))
    expect(fileName(versioned, 'other')).toBe(fileName(unversioned, 'other'))
  })

  it('emits identical content for unchanged chunks when the entry, its static imports, and its stylesheets change', async () => {
    const before = await build({ extraPages: 0, sharedVersion: 1, color: 'red' })
    const after = await build({ extraPages: 1, sharedVersion: 2, color: 'blue' })

    expect(before.importsEntrySpecifier).toBe(true)

    const entryChunk = Object.keys(before.contents).find(file => before.contents[file]!.includes('entry-chunk'))
    const sharedChunk = Object.keys(before.contents).find(file => before.contents[file]!.includes('shared 1'))
    expect(entryChunk).toBeDefined()
    expect(sharedChunk).toBeDefined()
    expect(before.contents[entryChunk!]).toContain(sharedChunk!)
    expect(entryChunk! in after.chunks).toBe(false)
    expect(sharedChunk! in after.chunks).toBe(false)

    const renamedStylesheets = before.stylesheets.filter(file => !after.stylesheets.includes(file))
    expect(renamedStylesheets.length).toBeGreaterThan(0)

    const shared = Object.keys(before.chunks).filter(file => file in after.chunks)
    const nestedChunk = shared.find(file => before.contents[file]!.includes('"#entry"') && before.contents[file]!.includes('count'))
    expect(nestedChunk).toBeDefined()
    expect(shared.some(file => before.contents[file]!.includes(nestedChunk!))).toBe(true)

    const collisions = shared.filter(file => before.chunks[file] !== after.chunks[file])
    expect(collisions).toEqual([])
  }, 240 * 1000)

  it('builds a synchronous entry chunk name body that is not an expression export', async () => {
    await writeFiles(tmpDir, { 'app/app.vue': '<template><div>ok</div></template>' })
    await buildFixture(tmpDir, { ssr: true }, (nuxt) => {
      nuxt.hook('vite:configResolved', () => {
        setBuildOutput('entryChunkName', () => 'const file = "custom-entry.js"\nexport { file as entryFileName }', nuxt)
      })
    })

    const serverDir = join(tmpDir, '.output/server')
    const files = await readdir(serverDir, { recursive: true })
    const server = await Promise.all(files.filter(file => file.endsWith('.mjs')).map(file => readFile(join(serverDir, file), 'utf8')))
    expect(server.join('\n')).toContain('custom-entry.js')
  }, 240 * 1000)

  it.each([false, true, 'hidden'] as const)('only generates chunk sourcemaps when outputOptions.sourcemap is enabled (%s)', (sourcemap) => {
    const plugin = StableEntryPlugin({
      buildOutputs: {},
      options: {
        dev: false,
        experimental: { entryImportMap: true },
        app: { buildAssetsDir: '/_nuxt/' },
      },
    } as unknown as Nuxt)
    const renderChunk = typeof plugin.renderChunk === 'function' ? plugin.renderChunk : plugin.renderChunk!.handler
    const entryFileName = '_nuxt/entry.abc123.js'
    const chunk = { fileName: '_nuxt/lazy.js', imports: [entryFileName] }
    const meta = { chunks: { [entryFileName]: { isEntry: true, name: 'entry', fileName: entryFileName } } }
    const code = 'import { a } from "./entry.abc123.js"; export { a }'

    const result = (renderChunk as any).call({}, code, chunk, { sourcemap }, meta)
    expect(result.code.toString()).toBe('import { a } from "#entry"; export { a }')
    if (!sourcemap) {
      expect(result.map).toBeNull()
    } else {
      const map = typeof result.map === 'string' ? JSON.parse(result.map) : result.map
      expect(map).not.toBeNull()
      expect(map.mappings.length).toBeGreaterThan(0)
      expect(map.sources).toContain(chunk.fileName)
    }

    expect((renderChunk as any).call({}, 'export const unchanged = 1', chunk, { sourcemap }, meta)).toBeUndefined()
  })
})
