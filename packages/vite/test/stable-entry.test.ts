import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { join } from 'pathe'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import { setBuildOutput } from '@nuxt/kit'

import { StableEntryPlugin } from '../src/plugins/stable-entry.ts'
import { buildFixture } from './utils.ts'

const tmpDir = fileURLToPath(new URL('./.tmp/stable-entry', import.meta.url))

async function writeApp (extraPages: number) {
  await mkdir(join(tmpDir, 'app/components'), { recursive: true })
  await mkdir(join(tmpDir, 'app/pages'), { recursive: true })
  await writeFile(join(tmpDir, 'app/app.vue'), '<template><div><NuxtPage /></div></template>')
  await writeFile(join(tmpDir, 'app/pages/index.vue'), [
    '<script setup>',
    'const Lazy = defineAsyncComponent(() => import(\'../components/Lazy.vue\'))',
    '</script>',
    '',
    '<template><div><Lazy /></div></template>',
  ].join('\n'))
  // a lazy component which itself lazily loads a component that pulls in the entry,
  // so the chunk for `Lazy.vue` carries a preload dependency list mentioning the entry
  await writeFile(join(tmpDir, 'app/components/Lazy.vue'), [
    '<script setup>',
    'const Nested = defineAsyncComponent(() => import(\'./Nested.vue\'))',
    '</script>',
    '',
    '<template><div><Nested /></div></template>',
  ].join('\n'))
  await writeFile(join(tmpDir, 'app/components/Nested.vue'), [
    '<script setup>',
    'const count = useState(\'count\', () => 0)',
    '</script>',
    '',
    '<template><p>{{ count }}</p></template>',
  ].join('\n'))
  for (let i = 0; i < extraPages; i++) {
    await writeFile(join(tmpDir, `app/pages/extra-${i}.vue`), `<template><p>extra ${i}</p></template>`)
  }
}

// a plugin pulls a module into the entry's static graph, and a code splitting group
// moves that module into its own chunk, so the entry statically imports a chunk
// that the nested lazy component only reaches through `#entry`. The marker keeps the
// entry chunk distinguishable from that chunk in the assertions below
async function writeSharedChunk (version: number) {
  await mkdir(join(tmpDir, 'app/plugins'), { recursive: true })
  await mkdir(join(tmpDir, 'app/utils'), { recursive: true })
  await writeFile(join(tmpDir, 'app/plugins/shared.ts'), [
    'import { sharedValue } from \'../utils/shared\'',
    '',
    'export default defineNuxtPlugin(() => ({ provide: { sharedValue, entryMarker: \'entry-chunk\' } }))',
  ].join('\n'))
  await writeFile(join(tmpDir, 'app/utils/shared.ts'), `export const sharedValue = ${JSON.stringify(`shared ${version}`)}`)
}

const sharedChunkConfig = {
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

// a global stylesheet ends up in the entry's CSS, which Vite adds to the preload list of
// every chunk whose walk reaches the entry
async function writeGlobalStylesheet (color: string) {
  await mkdir(join(tmpDir, 'app/assets'), { recursive: true })
  await writeFile(join(tmpDir, 'app/assets/global.css'), `body { color: ${color} }`)
}

const globalStylesheetConfig = { css: ['~/assets/global.css'] }

async function build (overrides: NuxtConfig = {}) {
  let buildAssetsDir = ''
  await buildFixture(tmpDir, { ssr: true, ...overrides }, (nuxt) => { buildAssetsDir = nuxt.options.app.buildAssetsDir })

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

// https://github.com/nuxt/nuxt/issues/36136
describe('stable entry', () => {
  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('emits identical content for chunks whose hashed filename is unchanged', async () => {
    await rm(tmpDir, { recursive: true, force: true })

    await writeApp(0)
    const before = await build()

    await writeApp(1)
    const after = await build()

    // guard against the assertion below passing vacuously if the entry is no
    // longer rewritten to a bare specifier
    expect(before.importsEntrySpecifier).toBe(true)

    const shared = Object.keys(before.chunks).filter(file => file in after.chunks)
    expect(shared.length).toBeGreaterThan(0)

    const collisions = shared.filter(file => before.chunks[file] !== after.chunks[file])
    expect(collisions).toEqual([])
  }, 240 * 1000)

  it('emits identical content for unchanged chunks when a chunk imported by the entry changes', async () => {
    await rm(tmpDir, { recursive: true, force: true })

    await writeApp(0)
    await writeSharedChunk(1)
    const before = await build(sharedChunkConfig)

    await writeSharedChunk(2)
    const after = await build(sharedChunkConfig)

    expect(before.importsEntrySpecifier).toBe(true)

    const entryChunk = Object.keys(before.contents).find(file => before.contents[file]!.includes('entry-chunk'))
    const sharedChunk = Object.keys(before.contents).find(file => before.contents[file]!.includes('shared 1'))
    expect(entryChunk).toBeDefined()
    expect(sharedChunk).toBeDefined()
    // guard against the shared module being inlined into the entry, which would leave the
    // second build with nothing to collide on
    expect(before.contents[entryChunk!]).toContain(sharedChunk!)

    const shared = Object.keys(before.chunks).filter(file => file in after.chunks)
    expect(shared.length).toBeGreaterThan(0)

    const collisions = shared.filter(file => before.chunks[file] !== after.chunks[file])
    expect(collisions).toEqual([])
  }, 240 * 1000)

  it('emits identical content for unchanged chunks when a stylesheet of the entry changes', async () => {
    await rm(tmpDir, { recursive: true, force: true })

    await writeApp(0)
    await writeGlobalStylesheet('red')
    const before = await build(globalStylesheetConfig)

    await writeGlobalStylesheet('blue')
    const after = await build(globalStylesheetConfig)

    expect(before.importsEntrySpecifier).toBe(true)
    // guard against the stylesheet not being renamed, which would leave nothing to collide on
    const renamed = before.stylesheets.filter(file => !after.stylesheets.includes(file))
    expect(renamed.length).toBeGreaterThan(0)

    const shared = Object.keys(before.chunks).filter(file => file in after.chunks)
    expect(shared.length).toBeGreaterThan(0)

    const collisions = shared.filter(file => before.chunks[file] !== after.chunks[file])
    expect(collisions).toEqual([])
  }, 240 * 1000)

  it('builds a synchronous entry chunk name body that is not an expression export', async () => {
    await rm(tmpDir, { recursive: true, force: true })

    await writeApp(0)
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
