import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'pathe'
import { afterAll, describe, expect, it } from 'vitest'
import type { IslandsV2Registry } from '../src/islands-v2/plugins/manifest'
import { islandsV2ScanPlugin } from '../src/islands-v2/plugins/scan-plugin'
import { scanClientTargets } from '../src/islands-v2/plugins/scan'

const roots: string[] = []

afterAll(() => {
  for (const root of roots) { rmSync(root, { recursive: true, force: true }) }
})

describe('islands v2 chunk refs', () => {
  it('hashes refs in production, the same for any project location', async () => {
    const first = await scan({ dev: false })
    const second = await scan({ dev: false })
    const [counter, other] = first.refs
    for (const ref of [counter, other]) {
      expect(ref).toMatch(/^[\w-]{10}$/)
      expect(ref).not.toMatch(/Counter|Other|vue|components/i)
    }
    expect(counter).not.toBe(other)
    expect(second.refs).toEqual(first.refs)
    expect(first.markerRefs).toEqual(first.refs)
  })

  it('keeps readable source paths in dev', async () => {
    expect((await scan({ dev: true })).refs).toEqual(['/components/Counter.vue', '/components/Other.vue'])
  })

  it.each([false, true])('fails when two files share a chunk ref (dev: %s)', async (dev) => {
    // Two copies of a package file have the same `<package>/<subpath>` ref.
    const files = { Counter: 'node_modules/pkg/Counter.vue', Other: 'node_modules/dep/node_modules/pkg/Counter.vue' }
    await expect(scan({ dev, files })).rejects.toThrow(/node_modules\/pkg\/Counter\.vue` and `.*\/node_modules\/dep\/node_modules\/pkg\/Counter\.vue` are both `v-load-client` targets with the chunk ref/)
  })

  it.each([false, true])('shares a chunk ref between a symlink and the file it links to (dev: %s)', async (dev) => {
    const files = { Counter: 'node_modules/.pnpm/pkg@1.0.0/node_modules/pkg/Counter.vue', Other: 'node_modules/pkg/Counter.vue' }
    const { markerRefs } = await scan({ dev, files, symlinks: { 'node_modules/pkg': 'node_modules/.pnpm/pkg@1.0.0/node_modules/pkg' } })
    expect(markerRefs[0]).toBeDefined()
    expect(markerRefs[1]).toBe(markerRefs[0])
  })

  it('skips files that vanish before the scan reads them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'islands-v2-chunk-ref-'))
    roots.push(root)
    const page = join(root, 'pages/index.vue')
    const counter = join(root, 'components/Counter.vue')
    mkdirSync(dirname(page), { recursive: true })
    writeFileSync(page, '<template><Counter v-load-client /></template>')
    const targets: string[] = []
    await scanClientTargets([join(root, 'pages/Gone.vue'), page], {
      root,
      additionalImports: new Map([['Counter', { path: counter, export: 'default' }]]),
      serverOnlyFiles: new Set(),
      registerTarget: (_, __, target) => { targets.push(target.path) },
      warn: () => {},
    })
    expect(targets).toEqual([counter])
  })
})

async function scan ({ dev, files = { Counter: 'components/Counter.vue', Other: 'components/Other.vue' }, symlinks = {} }: { dev: boolean, files?: Record<string, string>, symlinks?: Record<string, string> }) {
  const root = mkdtempSync(join(tmpdir(), 'islands-v2-chunk-ref-'))
  roots.push(root)
  const page = join(root, 'pages/index.vue')
  const additionalImports = new Map(Object.entries(files).map(([name, file]) => [name, { path: join(root, file), export: 'default' }]))
  const linked = new Set(Object.keys(symlinks))
  for (const file of [page, ...[...additionalImports.values()].map(target => target.path)]) {
    if ([...linked].some(link => file.startsWith(join(root, link) + '/'))) { continue }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  }
  for (const [link, target] of Object.entries(symlinks)) {
    mkdirSync(dirname(join(root, link)), { recursive: true })
    symlinkSync(join(root, target), join(root, link), 'junction')
  }
  writeFileSync(page, '<template><Counter v-load-client /><Other v-load-client /></template>')

  const registry: IslandsV2Registry = { targets: new Map(), components: new Map() }
  const plugin = islandsV2ScanPlugin({
    registry,
    dev,
    collectFiles: () => Promise.resolve([page]),
    components: () => ({ additionalImports, serverOnlyFiles: new Set() }),
  })
  const ctx = { resolve: () => Promise.resolve(null) }
  ;(plugin.configResolved as (config: unknown) => void)({ root, command: dev ? 'serve' : 'build' })
  await (plugin.buildStart as (this: unknown) => Promise<void>).call(ctx)
  return {
    refs: [...additionalImports.values()].map(target => registry.targets.get(target.path)),
    markerRefs: ['Counter', 'Other'].map(tag => registry.components.get(page)?.get(tag)?.chunk),
  }
}
