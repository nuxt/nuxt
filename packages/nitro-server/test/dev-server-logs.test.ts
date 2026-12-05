import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { consola } from 'consola'
import type { NitroApp } from 'nitro/types'

const hooks = createHooks<Record<string, (...args: any[]) => any>>()

vi.mock('nitro', () => ({ definePlugin: (plugin: unknown) => plugin }))
vi.mock('nitro/app', () => ({ useNitroHooks: () => hooks }))
vi.mock('nitro/h3', () => ({
  toRequest: (input: Request | URL | string, init?: RequestInit) => input instanceof Request ? input : new Request(input, init),
}))
vi.mock('#internal/dev-server-logs-options', () => ({ rootDir: '/app' }))

setFlagsFromString('--expose_gc')
const gc = runInNewContext('gc') as () => void

afterEach(() => {
  hooks.removeAllHooks()
  vi.restoreAllMocks()
})

describe('dev server logs plugin', () => {
  it('retains the request log context across GC while a streamed response finishes', async () => {
    const reporters: Array<{ log: (entry: any) => void }> = []
    vi.spyOn(consola, 'addReporter').mockImplementation((reporter) => {
      reporters.push(reporter as any)
      return consola
    })
    vi.spyOn(consola, 'wrapConsole').mockImplementation(() => {})

    vi.resetModules()
    const { default: plugin } = await import('../src/runtime/plugins/dev-server-logs.ts')

    let resolveStream!: () => void
    const streamGate = new Promise<void>((resolve) => { resolveStream = resolve })
    const closeContext = { bodyAppend: [] as string[] }

    const nitroApp = {
      fetch: () => Promise.resolve(new Response(new ReadableStream({
        async start (controller) {
          await streamGate
          reporters[0]!.log({ type: 'warn', level: 1, args: ['logged during streamed render'] })
          await hooks.callHook('render:html:close', closeContext)
          controller.enqueue(new TextEncoder().encode(closeContext.bodyAppend.join('')))
          controller.close()
        },
      }))),
    } as unknown as NitroApp

    ;(plugin as (app: NitroApp) => void)(nitroApp)

    const response = await nitroApp.fetch(new Request('http://127.0.0.1/dev-logs'))
    await new Promise(resolve => setTimeout(resolve, 10))
    gc()
    await new Promise(resolve => setTimeout(resolve, 10))
    gc()

    resolveStream()
    const html = await response.text()

    expect(html).toContain('data-nuxt-logs=')
    expect(html).toContain('logged during streamed render')
  })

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
    const { default: plugin } = await import('../src/runtime/plugins/dev-server-logs.ts')
    vi.doUnmock('errx')

    const collected: any[] = []
    hooks.hook('dev:ssr-logs', ({ logs }) => { collected.push(...logs) })
    const nitroApp = {
      fetch: async () => {
        reporters[0]!.log({ type, level: 2, args: ['message'] })
        await hooks.callHook('response')
        return new Response('')
      },
    } as unknown as NitroApp
    ;(plugin as (app: NitroApp) => void)(nitroApp)
    await nitroApp.fetch(new Request('http://127.0.0.1/'))
    return collected
  }

  it('omits nuxt server runtime frames from a log trace', async () => {
    const [log] = await collectLogs([
      'warn (file:///app/node_modules/.pnpm/@nuxt+nitro-server@5.0.0/node_modules/@nuxt/nitro-server/dist/runtime/utils/renderer/options.mjs:1:1)',
      'render (file:///workspace/packages/nitro-server/src/runtime/handlers/renderer.ts:1:1)',
      'fetch (file:///app/node_modules/@nuxt/nitro-server-nightly/dist/runtime/handlers/renderer.mjs:1:1)',
      'setup (file:///app/app/pages/index.vue:2:9)',
    ])
    expect(log.filename).toBe('app/pages/index.vue')
    expect(log.stack.map((entry: { source: string }) => entry.source)).toEqual(['/app/app/pages/index.vue'])
  })

  it('drops logs emitted by the vite-node entry', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:20:5)',
    ], 'success')
    expect(logs).toEqual([])
  })

  it('keeps throttled logs re-reported from the vite-node entry stack', async () => {
    const logs = await collectLogs([
      'warn (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], 'warn')
    expect(logs).toHaveLength(1)
  })

  it('keeps framework logs rendered through the vite-node entry', async () => {
    const logs = await collectLogs([
      'warn (file:///app/node_modules/@vue/runtime-core/dist/runtime-core.cjs.js:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ])
    expect(logs).toHaveLength(1)
  })
})
