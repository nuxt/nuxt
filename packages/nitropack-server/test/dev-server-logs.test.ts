import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { consola } from 'consola'
import { parse } from 'devalue'
import type { NitroApp } from 'nitropack/types'

vi.mock('#internal/dev-server-logs-options', () => ({ rootDir: '/app' }))
vi.mock('#internal/nuxt/vite-dev-options', () => ({ default: { socketPath: '', entryPath: '' } }))

const hooks = createHooks<Record<string, (...args: any[]) => any>>()

afterEach(() => {
  hooks.removeAllHooks()
  vi.restoreAllMocks()
})

describe('dev server logs plugin', () => {
  type Reporter = { log: (entry: any) => void }

  async function collectLogs (stack: string[], type = 'log', emit: (reporter: Reporter) => void | Promise<void> = reporter => reporter.log({ type, level: 2, args: ['message'] })) {
    const reporters: Reporter[] = []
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
          await emit(reporters[0]!)
          await hooks.callHook('afterResponse')
        },
      },
      hooks,
    } as unknown as NitroApp

    plugin(nitroApp)
    await nitroApp.h3App.handler({ path: '/', context: {} } as any)
    return collected
  }

  it('writes a logged regular expression as its source and flags when no app was rendered', async () => {
    const bodyAppend: string[] = []
    await collectLogs(['setup (file:///app/app/app.vue:2:9)'], 'log', async (reporter) => {
      reporter.log({ type: 'log', level: 2, args: [/a\/b/gi, runInNewContext('/foo/gi')] })
      await hooks.callHook('render:html', { bodyAppend }, { streaming: false })
    })
    const [log] = parse(/>(.*)<\/script>/s.exec(bodyAppend[0]!)![1]!, { RegExp: data => ({ reduced: data }) })
    expect(log.args).toEqual([{ reduced: ['a\\/b', 'gi'] }, { reduced: ['foo', 'gi'] }])
  })

  it('omits the vite server hmr summary logged while a request renders', async () => {
    const { logHmrUpdate } = await import('../src/runtime/vite/runner.ts')
    const success = vi.spyOn(consola, 'success')
    const logs = await collectLogs(['setup (file:///app/app/app.vue:2:9)'], 'success', async (reporter) => {
      await Promise.resolve()
      success.mockImplementation((...args) => reporter.log({ type: 'success', level: 3, args }))
      logHmrUpdate(2, 5)
    })
    expect(success).toHaveBeenCalledWith('Vite server hmr 2 files', 'in 5ms')
    expect(logs).toEqual([])
  })

  it('keeps throttled logs re-reported from the vite dev entry', async () => {
    const logs = await collectLogs([
      'warn (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/nitropack-server/dist/runtime/vite/entry.mjs:30:5)',
    ], 'warn')
    expect(logs).toHaveLength(1)
  })

  it('keeps framework logs rendered through the vite dev entry', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/@vue/runtime-core/dist/runtime-core.cjs.js:1:1)',
      'default (file:///app/node_modules/@nuxt/nitropack-server/dist/runtime/vite/entry.mjs:30:5)',
    ], 'success')
    expect(logs).toHaveLength(1)
  })

  it('keeps application logs rendered through the vite dev entry', async () => {
    const [log] = await collectLogs([
      'setup (file:///app/app/app.vue:2:9)',
      'default (file:///app/node_modules/@nuxt/nitropack-server/dist/runtime/vite/entry.mjs:30:5)',
    ], 'success')
    expect(log).toMatchObject({ type: 'success', args: ['message'] })
    expect(log.stack.map((entry: { source: string }) => entry.source)).toEqual([
      '/app/app/app.vue',
      '/app/node_modules/@nuxt/nitropack-server/dist/runtime/vite/entry.mjs',
    ])
  })
})
