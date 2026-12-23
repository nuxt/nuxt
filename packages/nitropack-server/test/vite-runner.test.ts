import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import vm from 'node:vm'
import type { Nuxt } from '@nuxt/schema'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import runner, { buildViteError, getCode, getCompiledPosition, invalidateDepTree, prepareStackTrace } from '../src/runtime/vite/runner.ts'
import type { ViteError } from '../src/runtime/vite/runner.ts'
import { viteDevFetch } from '../src/runtime/vite/client.ts'
import { createViteDevSocketServer, pickSocketPath, serializeViteError } from '../src/vite/socket-server.ts'

const options = vi.hoisted(() => ({ socketPath: '', entryPath: '' }))
vi.mock('#internal/nuxt/vite-dev-options', () => ({ default: options }))

// a literal inline map comment in this file would be picked up as its own sourcemap by vitest's module cache
function sourceMapComment (map: object) {
  return `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`
}

const useBoomSource = (message: string) => `export const value = ${JSON.stringify(message)}\nexport function useBoom () {\n  throw new Error(${JSON.stringify(message)})\n}\n`

// a directory name with a space, which vite percent-encodes in the `sourceURL` of the code it serves
const root = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt vite runner ')))
const useBoomFile = join(root, 'use-boom.ts')
const entryFile = join(root, 'entry.ts')
const brokenFile = join(root, 'broken.ts')
const groupedFile = join(root, '(group)', 'use-boom.ts')

let viteServer: ViteDevServer
let socketServer: Server
let socketDir: string | undefined

beforeAll(async () => {
  writeFileSync(useBoomFile, useBoomSource('boom'))
  writeFileSync(entryFile, `export { value, useBoom } from './use-boom.ts'\n`)
  writeFileSync(brokenFile, `export const broken = {\n`)
  mkdirSync(dirname(groupedFile))
  writeFileSync(groupedFile, useBoomSource('grouped'))

  viteServer = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  })
  const { socketPath, parentDir } = pickSocketPath(process.platform)
  socketDir = parentDir
  options.socketPath = socketPath
  socketServer = createViteDevSocketServer({} as Nuxt, viteServer, socketPath, () => [])
})

afterAll(async () => {
  ;(await viteDevFetch.ensureConnected()).destroy()
  socketServer.close()
  await viteServer.close()
  rmSync(root, { recursive: true, force: true })
  if (socketDir) {
    rmSync(socketDir, { recursive: true, force: true })
  }
})

function editUseBoom (message: string) {
  writeFileSync(useBoomFile, useBoomSource(message))
  for (const mod of viteServer.environments.ssr.moduleGraph.getModulesByFile(useBoomFile) || []) {
    viteServer.environments.ssr.moduleGraph.invalidateModule(mod)
  }
}

function stackOf (fn: () => void) {
  try {
    fn()
  } catch (error) {
    return (error as Error).stack!
  }
  throw new Error('did not throw')
}

describe('module runner', () => {
  it('evaluates a module fetched from the ssr environment', async () => {
    const entry = await runner.import(entryFile)
    expect(entry.value).toBe('boom')
  })

  it('maps frames raised in an evaluated module to their source position', async () => {
    const { useBoom } = await runner.import(entryFile)
    expect(stackOf(useBoom)).toContain(`    at useBoom (${useBoomFile}:3:9)`)
  })

  it('maps frames raised in a module with a parenthesis in its path', async () => {
    const { useBoom } = await runner.import(groupedFile)
    expect(stackOf(useBoom)).toContain(`    at useBoom (${groupedFile}:3:9)`)
  })

  it('exposes the code it evaluated with its inline sourcemap comment intact', async () => {
    await runner.import(entryFile)
    expect(getCode(useBoomFile)).toContain('throw new Error("boom")')
    expect(getCode(useBoomFile)).toContain('//# sourceMappingURL=data:application/json')
    expect(getCode(join(root, 'unknown.ts'))).toBeUndefined()
  })

  it('reports the position in the code it evaluated a source position was mapped from', async () => {
    await runner.import(entryFile)
    const position = getCompiledPosition(useBoomFile, 3, 9)!
    const line = getCode(useBoomFile)!.split('\n')[position.line - 1]!
    expect(line.slice(position.column - 1)).toMatch(/^new Error\("boom"\)/)
    expect(getCompiledPosition(join(root, 'unknown.ts'), 3, 9)).toBeUndefined()
  })

  it('evaluates a module and its importers again once they are invalidated', async () => {
    await runner.import(entryFile)
    editUseBoom('edited')
    try {
      const invalidated = invalidateDepTree([useBoomFile])
      expect([...invalidated]).toEqual(expect.arrayContaining([useBoomFile, entryFile]))

      const entry = await runner.import(entryFile)
      expect(entry.value).toBe('edited')
      expect(stackOf(entry.useBoom)).toContain(`    at useBoom (${useBoomFile}:3:9)`)
      expect(getCode(useBoomFile)).toContain('throw new Error("edited")')
    } finally {
      editUseBoom('boom')
      invalidateDepTree([useBoomFile])
    }
  })

  it('keeps a module it has not been told about', async () => {
    const before = await runner.import(entryFile)
    expect(invalidateDepTree([join(root, 'unknown.ts')]).size).toBe(0)
    expect(await runner.import(entryFile)).toBe(before)
  })

  it('rejects with the error built from the transform failure', async () => {
    const error = await runner.import(brokenFile).catch((error: ViteError) => error)
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({
      name: 'ViteError',
      statusMessage: 'Vite Error',
      id: brokenFile,
      plugin: 'vite:oxc',
      frame: expect.stringContaining('`}` expected'),
    })
  })

  it('leaves frames of files it did not evaluate alone', () => {
    const stack = (() => {
      try {
        vm.runInThisContext('var import_x;\nfunction useBoom() {\n  throw new Error("boom");\n}\nuseBoom()', { filename: '/src/not-evaluated.ts' })
      } catch (error) {
        return (error as Error).stack!
      }
    })()
    expect(stack).toContain('    at useBoom (/src/not-evaluated.ts:3:9)')
    expect(runner.evaluatedModules.getModuleById('/src/not-evaluated.ts')).toBeUndefined()
  })
})

describe('vite transform errors over the socket', () => {
  it('carries the location, plugin and code frame vite reported', () => {
    const error = Object.assign(new Error('[plugin:vite:vue] /src/pages/broken.vue:3:5 Element is missing end tag.\n\n1  |  <template>\n2  |    <div>\n'), {
      id: '/src/pages/broken.vue',
      frame: '1  |  <template>\n2  |    <div>\n',
      loc: { file: '/src/pages/broken.vue', line: 3, column: 5 },
      plugin: 'vite:vue',
      pluginCode: '<template><div></template>',
    })

    const built = buildViteError(serializeViteError(error, '/src/pages/broken.vue'), '/src/pages/broken.vue')

    expect(built).toMatchObject({
      id: '/src/pages/broken.vue',
      loc: { file: '/src/pages/broken.vue', line: 3, column: 5 },
      plugin: 'vite:vue',
      pluginCode: '<template><div></template>',
      frame: error.frame,
    })
    expect(built.message).toBe('Element is missing end tag.')
    expect('hint' in built).toBe(false)
  })

  it('falls back to the module id when vite reported no location', () => {
    const built = buildViteError(serializeViteError(new Error('Something broke'), '/src/pages/broken.vue'), '/src/pages/broken.vue')

    expect(built.loc).toBeUndefined()
    expect(built.id).toBe('/src/pages/broken.vue')
    expect(built.message).toBe('Something broke (/src/pages/broken.vue)')
  })
})

describe('module runner stacks', () => {
  describe('in a module node loaded itself', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-vite-runner-')))
    const sourceMapsEnabled = process.sourceMapsEnabled
    afterAll(() => {
      process.setSourceMapsEnabled(sourceMapsEnabled)
      rmSync(dir, { recursive: true, force: true })
    })

    // the same source, bundled a line down; loaded with `require`, as vitest transforms `import()`
    const load = (name: string, format: 'cjs' | 'esm', { enabledWhenThrown = true } = {}) => {
      const map = {
        version: 3,
        sources: ['useBoom.ts'],
        mappings: ';AAAO,gBAAS,UAAW;AACzB,QAAM,IAAI,MAAM,MAAM;AACxB;',
        names: [],
      }
      const file = join(dir, `${name}.${format === 'cjs' ? 'cjs' : 'mjs'}`)
      writeFileSync(file, `var import_x;\nfunction useBoom() {\n  throw new Error("boom");\n}\n${format === 'cjs' ? 'module.exports = useBoom' : 'export default useBoom'};\n`
        + sourceMapComment(map))
      process.setSourceMapsEnabled(true)
      const loaded = createRequire(import.meta.url)(file)
      const useBoom: () => void = format === 'cjs' ? loaded : loaded.default
      process.setSourceMapsEnabled(enabledWhenThrown)
      try {
        useBoom()
      } catch (error) {
        return { file, stack: (error as Error).stack! }
      }
      throw new Error('did not throw')
    }

    it('maps its frames as node would with source maps enabled', () => {
      const { stack } = load('mapped', 'cjs')
      expect(stack).toContain(`    at useBoom (${join(dir, 'useBoom.ts')}:2:9)`)
    })

    it('maps the frames of an ES module, named by its file url', () => {
      const { stack } = load('mapped-esm', 'esm')
      expect(stack).toContain(`    at useBoom (${join(dir, 'useBoom.ts')}:2:9)`)
    })

    it('leaves its frames alone once source maps are turned off', () => {
      const { file, stack } = load('turned-off', 'cjs', { enabledWhenThrown: false })
      expect(stack).toContain(`    at useBoom (${file}:3:9)`)
    })
  })

  it('leaves a frame alone when its reported position is not in the text', () => {
    const callSite = {
      toString: () => 'useBoom (<anonymous>)',
      getFileName: () => useBoomFile,
      getLineNumber: () => 3,
      getColumnNumber: () => 9,
    } as unknown as NodeJS.CallSite

    expect(prepareStackTrace(new Error('boom'), [callSite])).toBe('Error: boom\n    at useBoom (<anonymous>)')
  })
})
