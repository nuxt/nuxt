import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolve } from 'pathe'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Component } from '@nuxt/schema'
import { type ScanSfcOptions, type ScannedImport, collectSfcFiles, indexComponents, scanClientTargets, scanSfcSource } from '../src/islands-v2/plugins/scan'

const tmpDir = fileURLToPath(new URL('./.tmp/islands-v2-scan', import.meta.url))
const root = path.resolve('/project/app')
const file = path.join(root, 'pages/index.vue')

function abs (...segments: string[]) {
  return resolve(...segments)
}

function createOptions (overrides: Partial<ScanSfcOptions> = {}) {
  const targets: string[] = []
  const tags: [sfcFile: string, tag: string, target: ScannedImport][] = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const warn = vi.fn((_key: string, report: () => Error) => report())
  const options: ScanSfcOptions = {
    root,
    additionalImports: new Map(),
    serverOnlyFiles: new Set(),
    registerTarget (sfcFile, tag, target) {
      targets.push(target.path)
      tags.push([sfcFile, tag, target])
    },
    warn,
    ...overrides,
  }
  return { options, targets, tags, warn }
}

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

describe('scanSfcSource', () => {
  it('registers targets imported by the script by tag, with their export, resolving aliases through the bundler', async () => {
    const { options, tags, warn } = createOptions({
      resolveImport: source => Promise.resolve(source === '~/components/Aliased.vue' ? abs(root, 'components/Aliased.vue') + '?v=1' : null),
    })
    await scanSfcSource([
      '<script setup lang="ts">',
      'import Local from \'../components/Local.vue\'',
      'import Aliased from \'~/components/Aliased.vue\'',
      'import { Named } from \'../components/named\'',
      'import type { Props } from \'./types\'',
      '</script>',
      '<template><Local v-load-client /><Aliased v-load-client="cond" /><Named v-load-client /><Local v-load-client /></template>',
    ].join('\n'), file, options)
    const sfcFile = abs(file)
    expect(tags).toEqual([
      [sfcFile, 'Local', { path: abs(root, 'components/Local.vue'), export: 'default' }],
      [sfcFile, 'Aliased', { path: abs(root, 'components/Aliased.vue'), export: 'default' }],
      [sfcFile, 'Named', { path: abs(root, 'components/named'), export: 'Named' }],
    ])
    expect(warn).not.toHaveBeenCalled()
  })

  it('registers auto-imported components under every tag casing, keeping their export', async () => {
    const target = { path: abs(root, 'components/MyButton.ts'), export: 'MyButton' }
    const { options, tags } = createOptions({ additionalImports: new Map([['MyButton', target]]) })
    await scanSfcSource('<template><my-button v-load-client /><MyButton v-load-client /></template>', file, options)
    expect(tags.map(([, tag, scanned]) => [tag, scanned])).toEqual([['my-button', target], ['MyButton', target]])
  })

  it('warns for `<component :is>` and unresolvable tags', async () => {
    const { options, targets, warn } = createOptions()
    await scanSfcSource('<template><component :is="X" v-load-client /><Missing v-load-client /></template>', file, options)
    expect(targets).toEqual([])
    expect(warn.mock.results.map(({ value }) => value.message)).toEqual([
      expect.stringContaining('uses `v-load-client` on `<component :is>`, which cannot be scanned'),
      expect.stringContaining('uses `v-load-client` on `<Missing>`, which resolves through neither'),
    ])
  })

  it('ignores files without the marker', async () => {
    const { options, targets, warn } = createOptions({
      additionalImports: new Map([['Foo', { path: abs(root, 'components/Foo.vue'), export: 'default' }]]),
    })
    await scanSfcSource('<template><Foo /></template>', file, options)
    expect(targets).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('server-only targets', () => {
  const component = (pascalName: string, fileName: string, extra: Partial<Component> = {}): Component => ({
    pascalName,
    kebabName: pascalName.toLowerCase(),
    filePath: abs(root, 'components', fileName),
    shortPath: `components/${fileName}`,
    chunkName: `components/${pascalName.toLowerCase()}`,
    export: 'default',
    prefetch: false,
    preload: false,
    mode: 'all',
    ...extra,
  })
  const index = indexComponents([
    component('Pair', 'Pair.server.vue', { mode: 'server' }),
    component('Pair', 'Pair.client.vue', { mode: 'client' }),
    component('Solo', 'Solo.server.vue', { mode: 'server' }),
    component('Isle', 'islands/Isle.vue', { mode: 'server', island: true }),
    component('Extended', 'Extended.vue', { island: true }),
    component('Universal', 'Universal.vue'),
    component('OnlyClient', 'OnlyClient.client.vue', { mode: 'client' }),
    component('OnlyClient', '/runtime/server-placeholder.js', { mode: 'server', _raw: true }),
  ])
  const scan = async (template: string, overrides: Partial<ScanSfcOptions> = {}) => {
    const result = createOptions({ ...index, ...overrides })
    await scanSfcSource(template, file, result.options)
    return result
  }

  it('resolves auto-imported pairs to their client half, flagged to mount', async () => {
    const { tags, targets, warn } = await scan('<template><Pair v-load-client /><pair v-load-client /><Universal v-load-client /><OnlyClient v-load-client /></template>')
    expect(targets.slice(0, 2)).toEqual([abs(root, 'components/Pair.client.vue'), abs(root, 'components/Pair.client.vue')])
    expect(tags.map(([, tag, target]) => [tag, target.mount])).toEqual([['Pair', true], ['pair', true], ['Universal', undefined], ['OnlyClient', undefined]])
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps the client half when the server build resolves client files to the placeholder', async () => {
    const { targets, warn } = await scan('<template><Pair v-load-client /></template>', {
      resolveImport: () => Promise.resolve('/runtime/server-placeholder.js'),
    })
    expect(targets).toEqual([abs(root, 'components/Pair.client.vue')])
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps universal and client-only components', async () => {
    const { targets, warn } = await scan('<template><Universal v-load-client /><OnlyClient v-load-client /></template>')
    expect(targets).toEqual([abs(root, 'components/Universal.vue'), abs(root, 'components/OnlyClient.client.vue')])
    expect(warn).not.toHaveBeenCalled()
  })

  it('refuses unpaired server components and islands with a warning', async () => {
    const { targets, warn } = await scan('<template><Solo v-load-client /><Isle v-load-client /><Extended v-load-client /></template>')
    expect(targets).toEqual([])
    expect(warn.mock.results.map(({ value }) => value.message)).toEqual(['Solo', 'Isle', 'Extended'].map(tag =>
      expect.stringContaining(`uses \`v-load-client\` on \`<${tag}>\`, a server-only component, which cannot load on the client`),
    ))
  })

  it('refuses server files imported explicitly, including the server half of a pair', async () => {
    const { targets, warn } = await scan([
      '<script setup>',
      'import Pair from \'../components/Pair.server.vue\'',
      'import Solo from \'~/components/Solo.server.vue\'',
      '</script>',
      '<template><Pair v-load-client /><Solo v-load-client /></template>',
    ].join('\n'), {
      resolveImport: source => Promise.resolve(source === '~/components/Solo.server.vue' ? abs(root, 'components/Solo.server.vue') : null),
    })
    expect(targets).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('refuses server components registered by a specifier the bundler resolves', async () => {
    const resolved = abs(root, 'node_modules/pkg/Remote.vue')
    const { targets, warn } = await scan('<script setup>import Direct from \'pkg/Remote.vue\'</script><template><Remote v-load-client /><Direct v-load-client /></template>', {
      ...indexComponents([component('Remote', '', { filePath: 'pkg/Remote.vue', mode: 'server' })]),
      resolveImport: source => Promise.resolve(source === 'pkg/Remote.vue' ? resolved : null),
    })
    expect(targets).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
  })
})

describe('scanClientTargets', () => {
  it('scans every layer directory, including one inside node_modules, but skips nested node_modules', async () => {
    const appDir = path.join(tmpDir, 'app')
    const layerDir = path.join(tmpDir, 'node_modules/layer/app')
    const sfc = (tag: string) => `<script setup>import ${tag} from './${tag}.vue'</script><template><${tag} v-load-client /></template>`
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(path.join(appDir, 'node_modules/dep'), { recursive: true })
    await mkdir(layerDir, { recursive: true })
    await writeFile(path.join(appDir, 'App.vue'), sfc('AppTarget'))
    await writeFile(path.join(appDir, 'node_modules/dep/Dep.vue'), sfc('DepTarget'))
    await writeFile(path.join(layerDir, 'Layer.vue'), sfc('LayerTarget'))

    const { options, targets } = createOptions({ root: appDir })
    await scanClientTargets(await collectSfcFiles([appDir, layerDir, appDir]), options)
    expect(targets.sort()).toEqual([abs(appDir, 'AppTarget.vue'), abs(layerDir, 'LayerTarget.vue')])
  })
})
