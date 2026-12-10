import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { trackInvalidates } from '../src/vite/invalidation.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-vite-invalidation-')))
const entryFile = join(root, 'entry.ts')
const depFile = join(root, 'dep.ts')
const VIRTUAL_ID = '\0virtual:thing'

let viteServer: ViteDevServer
let collect: () => string[]

beforeAll(async () => {
  writeFileSync(entryFile, `export { value } from './dep.ts'\n`)
  writeFileSync(depFile, `import thing from 'virtual:thing'\nexport const value = thing\n`)

  viteServer = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: 'virtual-thing',
      resolveId: id => id === 'virtual:thing' ? VIRTUAL_ID : undefined,
      load: id => id === VIRTUAL_ID ? 'export default 1' : undefined,
    }],
  })
  collect = trackInvalidates(viteServer).collect

  const ssr = viteServer.environments.ssr
  await ssr.fetchModule(entryFile)
  await ssr.fetchModule(depFile)
  await ssr.fetchModule(VIRTUAL_ID)
  collect()
})

afterAll(async () => {
  await viteServer.close()
  rmSync(root, { recursive: true, force: true })
})

describe('trackInvalidates', () => {
  it('collects a changed file once', () => {
    viteServer.watcher.emit('all', 'change', depFile)

    expect(collect()).toContain(depFile)
    expect(collect()).toEqual([])
  })

  it('invalidates the virtual modules a changed file imports in the ssr graph', async () => {
    const ssrGraph = viteServer.environments.ssr.moduleGraph
    await viteServer.environments.ssr.fetchModule(depFile)
    await viteServer.environments.ssr.fetchModule(VIRTUAL_ID)
    expect(ssrGraph.getModuleById(VIRTUAL_ID)?.transformResult).toBeTruthy()

    viteServer.watcher.emit('all', 'change', depFile)

    expect(collect()).toContain(VIRTUAL_ID)
    expect(ssrGraph.getModuleById(VIRTUAL_ID)?.transformResult).toBeNull()
  })

  it('collects an ssr module invalidated without a file change, with its importers', async () => {
    const ssrGraph = viteServer.environments.ssr.moduleGraph
    await viteServer.environments.ssr.fetchModule(VIRTUAL_ID)
    const mod = ssrGraph.getModuleById(VIRTUAL_ID)!

    ssrGraph.invalidateModule(mod, undefined, undefined, true)

    expect(collect()).toEqual(expect.arrayContaining([VIRTUAL_ID, depFile, entryFile]))
    expect(collect()).toEqual([])
  })
})
