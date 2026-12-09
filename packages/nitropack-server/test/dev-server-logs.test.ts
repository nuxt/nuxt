import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { consola } from 'consola'
import type { NitroApp } from 'nitropack/types'

vi.mock('#internal/dev-server-logs-options', () => ({ rootDir: '/app' }))

const hooks = createHooks<Record<string, (...args: any[]) => any>>()

afterEach(() => {
  hooks.removeAllHooks()
  vi.restoreAllMocks()
})

describe('dev server logs plugin', () => {
  async function collectLogs (stack: string[], type = 'log') {
    const reporters: Array<{ log: (entry: any) => void }> = []
    vi.spyOn(consola, 'addReporter').mockImplementation((reporter) => {
      reporters.push(reporter as any)
      return consola
    })
    vi.spyOn(consola, 'wrapConsole').mockImplementation(() => {})
    vi.resetModules()
    vi.doMock('errx', async importOriginal => ({
      ...await importOriginal<typeof import('errx')>(),
      captureRawStackTrace: () => ['Error', ...stack.map(frame => `    at ${frame}`)].join('\n'),
    }))
    let plugin: (app: NitroApp) => void
    try {
      ({ default: plugin } = await import('../src/runtime/plugins/dev-server-logs.ts'))
    } finally {
      vi.doUnmock('errx')
    }

    const collected: any[] = []
    hooks.hook('dev:ssr-logs', ({ logs }: { logs: any[] }) => { collected.push(...logs) })
    const nitroApp = {
      h3App: {
        handler: async () => {
          reporters[0]!.log({ type, level: 2, args: ['message'] })
          await hooks.callHook('afterResponse')
        },
      },
      hooks,
    } as unknown as NitroApp

    plugin(nitroApp)
    await nitroApp.h3App.handler({ path: '/', context: {} } as any)
    return collected
  }

  it('drops the hmr summary logged from the vite-node entry', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:20:5)',
    ], 'success')
    expect(logs).toEqual([])
  })

  it('drops the hmr summary logged from the vite-node entry source', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///workspace/packages/vite/src/vite-node-entry.ts:27:13)',
    ], 'success')
    expect(logs).toEqual([])
  })

  it('keeps throttled logs re-reported from the vite-node entry', async () => {
    const logs = await collectLogs([
      'warn (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], 'warn')
    expect(logs).toHaveLength(1)
  })

  it('keeps framework logs rendered through the vite-node entry', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/@vue/runtime-core/dist/runtime-core.cjs.js:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], 'success')
    expect(logs).toHaveLength(1)
  })

  it('keeps application logs rendered through the vite-node entry', async () => {
    const [log] = await collectLogs([
      'setup (file:///app/app/app.vue:2:9)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], 'success')
    expect(log).toMatchObject({ type: 'success', args: ['message'] })
    expect(log.stack.map((entry: { source: string }) => entry.source)).toEqual([
      '/app/app/app.vue',
      '/app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs',
    ])
  })
})
