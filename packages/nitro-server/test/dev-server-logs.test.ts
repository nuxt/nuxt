import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { consola } from 'consola'
import { parse } from 'devalue'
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

  async function collectLogs (stack: string[], options: { type?: string, host?: 'nuxt4' | 'nuxt5', args?: unknown[], bodyAppend?: string[] } = {}) {
    const { type = 'log', host = 'nuxt5', args = ['message'], bodyAppend } = options
    const reporters: Array<{ log: (entry: any) => void }> = []
    vi.spyOn(consola, 'addReporter').mockImplementation((reporter) => {
      reporters.push(reporter as any)
      return consola
    })
    vi.spyOn(consola, 'wrapConsole').mockImplementation(() => {})
    vi.resetModules()
    vi.doMock('#internal/nuxt/host', () => vi.importActual(`../src/runtime/host/${host}.ts`))
    vi.doMock('errx', async importOriginal => ({
      ...await importOriginal<typeof import('errx')>(),
      captureRawStackTrace: () => ['Error', ...stack.map(frame => `    at ${frame}`)].join('\n'),
    }))
    let plugin: unknown
    try {
      ({ default: plugin } = await import('../src/runtime/plugins/dev-server-logs.ts'))
    } finally {
      vi.doUnmock('errx')
      vi.doUnmock('#internal/nuxt/host')
    }

    const collected: any[] = []
    hooks.hook('dev:ssr-logs', ({ logs }) => { collected.push(...logs) })
    const nitroApp = {
      fetch: async () => {
        reporters[0]!.log({ type, level: 2, args })
        if (bodyAppend) { await hooks.callHook('render:html', { bodyAppend }, { streaming: false }) }
        await hooks.callHook('response')
        return new Response('')
      },
    } as unknown as NitroApp
    ;(plugin as (app: NitroApp) => void)(nitroApp)
    await nitroApp.fetch(new Request('http://127.0.0.1/'))
    return collected
  }

  it('writes a logged regular expression as its source and flags when no app was rendered', async () => {
    const bodyAppend: string[] = []
    await collectLogs(['setup (file:///app/app/pages/index.vue:2:9)'], { args: [/a\/b/gi, runInNewContext('/foo/gi')], bodyAppend })
    const [log] = parse(/>(.*)<\/script>/s.exec(bodyAppend[0]!)![1]!, { RegExp: data => ({ reduced: data }) })
    expect(log.args).toEqual([{ reduced: ['a\\/b', 'gi'] }, { reduced: ['foo', 'gi'] }])
  })

  it('leaves a logged regular expression to devalue on a nuxt 4 host, whose app has no reviver for it', async () => {
    const bodyAppend: string[] = []
    await collectLogs(['setup (file:///app/app/pages/index.vue:2:9)'], { args: [/a\/b/gi], bodyAppend, host: 'nuxt4' })
    const [log] = parse(/>(.*)<\/script>/s.exec(bodyAppend[0]!)![1]!)
    expect(log.args).toEqual([/a\/b/gi])
  })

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

  it('omits consola frames from a log trace', async () => {
    const [log] = await collectLogs([
      'warn (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'setup (file:///app/app/pages/index.vue:2:9)',
    ], { type: 'warn' })
    expect(log.filename).toBe('app/pages/index.vue')
    expect(log.stack.map((entry: { source: string }) => entry.source)).toEqual(['/app/app/pages/index.vue'])
  })

  it('drops vite-node entry success logs on a nuxt 4 host', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:20:5)',
    ], { type: 'success', host: 'nuxt4' })
    expect(logs).toEqual([])
  })

  it('keeps vite-node entry success logs on a nuxt 5 host', async () => {
    const logs = await collectLogs([
      'success (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:20:5)',
    ], { type: 'success', host: 'nuxt5' })
    expect(logs).toHaveLength(1)
  })

  it('keeps throttled logs re-reported from the vite-node entry stack on a nuxt 4 host', async () => {
    const logs = await collectLogs([
      'warn (file:///app/node_modules/consola/dist/core.mjs:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], { type: 'warn', host: 'nuxt4' })
    expect(logs).toHaveLength(1)
  })

  it('keeps framework logs rendered through the vite-node entry on a nuxt 4 host', async () => {
    const logs = await collectLogs([
      'warn (file:///app/node_modules/@vue/runtime-core/dist/runtime-core.cjs.js:1:1)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], { type: 'success', host: 'nuxt4' })
    expect(logs).toHaveLength(1)
  })

  it('keeps application logs rendered through the vite-node entry on a nuxt 4 host', async () => {
    const [log] = await collectLogs([
      'setup (file:///app/app/pages/index.vue:2:9)',
      'default (file:///app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs:30:5)',
    ], { type: 'success', host: 'nuxt4' })
    expect(log.filename).toBe('app/pages/index.vue')
    expect(log.stack.map((entry: { source: string }) => entry.source)).toEqual([
      '/app/app/pages/index.vue',
      '/app/node_modules/@nuxt/vite-builder/dist/vite-node-entry.mjs',
    ])
  })
})
