import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundlerDiagnostics, kServerApi } from '@nuxt/kit/internal'
import type { DevCssModuleNode } from '@nuxt/kit/internal'
import type { DevServerHandler, Nuxt, ResolvedCSPOptions } from '@nuxt/schema'
import type { Plugin } from 'vite'

import { setupDevServer } from '../src/dev.ts'
import { DEV_CLIENT_CSS_EVENT, DEV_CLIENT_CSS_SEED } from '../src/runtime/dev-css.ts'
import type { DevClientCssGetter } from '../src/runtime/dev-css.ts'

type Handle = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void

const spyOnFailure = () => vi.spyOn(bundlerDiagnostics, 'NUXT_B7036').mockImplementation(() => undefined as never)

async function serve (options: { ssrLoadModule?: () => Promise<unknown>, hasErrorLogged?: (error: unknown) => boolean, handle?: Handle, runnable?: boolean, rootDir?: string, baseURL?: string, ssrModules?: Map<string, DevCssModuleNode>, devServerHandlers?: DevServerHandler[], document?: string, csp?: ResolvedCSPOptions }) {
  let devMiddleware: Handle | undefined
  const viteServer = {
    middlewares: {
      handle: options.handle ?? ((req, res, next) => devMiddleware ? devMiddleware(req, res, next) : next()) satisfies Handle,
      use: (handle: Handle) => { devMiddleware = handle },
    },
    environments: { ssr: options.runnable === false ? {} : { runner: {}, moduleGraph: { urlToModuleMap: options.ssrModules ?? new Map() } } },
    config: { logger: { hasErrorLogged: options.hasErrorLogged ?? (() => false) }, server: { fs: { allow: [] } } },
    ssrLoadModule: options.ssrLoadModule,
    transformIndexHtml: (_url: string, html: string) => html,
  }
  const nuxt = {
    options: {
      rootDir: options.rootDir ?? '/app',
      srcDir: options.rootDir ?? '/app',
      alias: {},
      css: [],
      modulesDir: [],
      _layers: options.rootDir ? [{ config: { rootDir: options.rootDir } }] : [],
      app: { baseURL: options.baseURL ?? '/' },
      devServer: { errorChannel: '/__nuxt_dev__/error' },
      devServerHandlers: options.devServerHandlers ?? [],
      vite: { plugins: [] },
      csp: options.csp ?? false,
      dev: true,
      test: true,
    },
    hook: (name: string, fn: (server: unknown) => void) => name === 'vite:serverCreated' && fn(viteServer),
  } as unknown as Nuxt
  setupDevServer(nuxt, options.document ?? '/app/index.html', options.document ? undefined : '/app/.nuxt/vite-server/server-entry.mjs')
  if (options.rootDir || options.devServerHandlers?.length) {
    const plugin = (nuxt.options.vite.plugins as Plugin[]).find(plugin => plugin.name === 'nuxt:vite-server:dev')!
    ;(plugin.configureServer as { handler: (server: unknown) => () => void }).handler({ ...viteServer, environments: {} })()
  }

  const server = createServer(nuxt.server!.handler as Parameters<typeof createServer>[1])
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    fetch: (path: string) => fetch(`http://127.0.0.1:${port}${path}`),
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

describe('the dev server', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('responds with an error to a request it fails, and keeps serving', async () => {
    const failure = spyOnFailure()
    const server = await serve({
      ssrLoadModule: vi.fn()
        .mockRejectedValueOnce(new Error('cannot load the server entry', { cause: new Error('missing module') }))
        .mockResolvedValue({ fetch: () => new Response('rendered') }),
    })

    expect((await server.fetch('/about')).status).toBe(500)
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', url: '/about', error: expect.stringMatching(/cannot load the server entry[\s\S]*\[cause\]: Error: missing module/), headersSent: false }), { method: 'error' })
    expect(await (await server.fetch('/about')).text()).toBe('rendered')
    await server.close()
  })

  it('reads the styles of the ssr module graph each time the render asks for them', async () => {
    const ssrModules = new Map<string, DevCssModuleNode>()
    const style = '/app/pages/index.vue?vue&type=style&index=0&lang.css'
    let getDevClientCss: DevClientCssGetter | undefined
    const server = await serve({
      ssrModules,
      ssrLoadModule: () => Promise.resolve({
        setDevClientCss: (getter: DevClientCssGetter) => { getDevClientCss = getter },
        fetch: async (_request: Request, context?: unknown) => {
          expect(context).toBeUndefined()
          const before = await getDevClientCss!()
          ssrModules.set(style, { importers: new Set([{ id: '/app/pages/index.vue' }]) })
          const after = await getDevClientCss!()
          return Response.json({ before, after })
        },
      }),
    })

    expect(await (await server.fetch('/')).json()).toEqual({ before: [], after: [style] })
    await server.close()
  })

  it('leaves an error vite has logged to vite', async () => {
    const failure = spyOnFailure()
    const error = new Error('cannot evaluate the server entry')
    const server = await serve({
      ssrLoadModule: () => Promise.reject(error),
      hasErrorLogged: logged => logged === error,
    })

    expect((await server.fetch('/about')).status).toBe(500)
    expect(failure).not.toHaveBeenCalled()
    await server.close()
  })

  it('cuts off a response it fails after sending the headers, and keeps serving', async () => {
    const failure = spyOnFailure()
    const handle = vi.fn<Handle>((_req, _res, next) => next())
      .mockImplementationOnce((_req, res, next) => {
        res.writeHead(200).write('partial')
        next(new Error('failed mid-response'))
      })
    const server = await serve({ handle, ssrLoadModule: () => Promise.resolve({ fetch: () => new Response('rendered') }) })

    await expect(server.fetch('/about').then(response => response.text())).rejects.toThrow()
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ headersSent: true }), { method: 'error' })
    expect(await (await server.fetch('/about')).text()).toBe('rendered')
    await server.close()
  })

  it('reports once that requests fall through a target running the ssr environment', async () => {
    const fallthrough = vi.spyOn(bundlerDiagnostics, 'NUXT_B7037').mockImplementation(() => undefined as never)
    const server = await serve({ runnable: false })

    expect((await server.fetch('/about')).status).toBe(500)
    expect((await server.fetch('/')).status).toBe(500)
    expect(fallthrough).toHaveBeenCalledOnce()
    await server.close()
  })

  it('serves the public directory under the base URL', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-vite-server-dev-'))
    await mkdir(join(rootDir, 'public'))
    await writeFile(join(rootDir, 'public/static.txt'), 'static-asset')
    const server = await serve({ rootDir, baseURL: '/app/', ssrLoadModule: () => Promise.resolve({ fetch: () => new Response('rendered') }) })

    try {
      expect(await (await server.fetch('/app/static.txt')).text()).toBe('static-asset')
      expect(await (await server.fetch('/static.txt')).text()).toBe('rendered')
    } finally {
      await server.close()
      await rm(rootDir, { recursive: true, force: true })
    }
  })

  it.each([
    [false, 'content-security-policy'],
    [true, 'content-security-policy-report-only'],
  ])('sends the CSP of the SPA document with `reportOnly: %s`', async (reportOnly, header) => {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-vite-server-dev-'))
    const document = join(dir, 'index.html')
    await writeFile(document, '<head></head><script>start()</script>')
    const server = await serve({ document, csp: { reportOnly, nonce: true, directives: { 'script-src': ['\'strict-dynamic\''] } } })

    try {
      const res = await server.fetch('/')
      expect(await res.text()).toBe('<head></head><script>start()</script>')
      expect(res.headers.get(header)).toMatch(/^script-src 'self' .*'sha256-[^']+'/)
    } finally {
      await server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('serves portable dev server handlers with peer IP and falls through on non-matching paths', async () => {
    const devHandler = Object.defineProperty({
      route: '/.well-known/appspecific/com.chrome.devtools.json',
      method: 'GET' as const,
      handler: (event: { req: Request & { ip?: string } }) => ({ ip: event.req.ip }),
    }, kServerApi, { value: 'nuxt' })
    const server = await serve({
      devServerHandlers: [devHandler],
      ssrLoadModule: () => Promise.resolve({ fetch: () => new Response('rendered') }),
    })

    try {
      const res = await server.fetch('/.well-known/appspecific/com.chrome.devtools.json')
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ip: '127.0.0.1' })

      const page = await server.fetch('/about')
      expect(page.status).toBe(200)
      expect(await page.text()).toBe('rendered')
    } finally {
      await server.close()
    }
  })
})

function createCssPlugin (serverEntry?: string) {
  const nuxt = {
    options: {
      rootDir: '/app',
      srcDir: '/app',
      alias: {},
      css: [],
      modulesDir: [],
      _layers: [],
      app: { baseURL: '/' },
      devServer: { errorChannel: '/__nuxt_dev__/error' },
      vite: { plugins: [] },
    },
    hook: () => {},
  } as unknown as Nuxt
  setupDevServer(nuxt, '/app/index.html', serverEntry)
  return (nuxt.options.vite.plugins as Plugin[]).find(plugin => plugin.name === 'nuxt:vite-server:dev-client-css')
}

function createEnvironment (consumer: 'client' | 'server', modules = new Map<string, DevCssModuleNode>()) {
  const listeners = new Map<string, Array<() => void>>()
  const sent: Array<{ event: string, data: unknown }> = []
  return {
    mode: 'dev' as const,
    config: { consumer },
    moduleGraph: { urlToModuleMap: modules },
    hot: {
      on: (event: string, listener: () => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener])
      },
      send: (event: string, data: unknown) => {
        sent.push({ event, data })
      },
    },
    transformRequest: vi.fn(() => Promise.resolve(null)),
    emit (event: string) {
      for (const listener of listeners.get(event) ?? []) {
        listener()
      }
    },
    sent,
    modules,
  }
}

describe('dev client css plugin', () => {
  it('is omitted when there is no server entry', () => {
    expect(createCssPlugin(undefined)).toBeUndefined()
  })

  it('pushes css over the hot channel of each server environment, not the client', async () => {
    const plugin = createCssPlugin('/app/.nuxt/vite-server/server-entry.mjs')!
    const style = '/app/pages/styled.vue?vue&type=style&index=0&lang.css'
    const client = createEnvironment('client')
    const worker = createEnvironment('server', new Map([[style, { importers: new Set([{ id: '/app/pages/styled.vue' }]) }]]))

    ;(plugin.configureServer as (server: unknown) => void)({ environments: { client, worker } })

    client.emit(DEV_CLIENT_CSS_SEED)
    worker.emit(DEV_CLIENT_CSS_SEED)
    expect(client.sent).toEqual([])
    expect(worker.sent).toEqual([{ event: DEV_CLIENT_CSS_EVENT, data: [style] }])

    const transform = (plugin.transform as { handler: (this: { environment: unknown }, code: string, id: string) => void }).handler
    const secondStyle = '/app/pages/about.vue?vue&type=style&index=0&lang.css'
    worker.modules.set(secondStyle, { importers: new Set([{ id: '/app/pages/about.vue' }]) })
    transform.call({ environment: client }, '', secondStyle)
    transform.call({ environment: worker }, '', '/app/pages/about.vue')
    expect(worker.sent).toHaveLength(1)

    transform.call({ environment: worker }, '', secondStyle)
    expect(worker.sent.at(-1)).toEqual({ event: DEV_CLIENT_CSS_EVENT, data: [style, secondStyle] })

    const hotUpdate = plugin.hotUpdate as (this: { environment: unknown }, ctx: { modules: Array<{ url: string }> }) => Promise<void>
    worker.transformRequest.mockImplementationOnce(() => {
      worker.modules.delete(secondStyle)
      return Promise.resolve(null)
    })
    await hotUpdate.call({ environment: client }, { modules: [{ url: '/app/pages/about.vue' }] })
    await hotUpdate.call({ environment: worker }, { modules: [] })
    expect(worker.sent).toHaveLength(2)

    await hotUpdate.call({ environment: worker }, { modules: [{ url: '/app/pages/about.vue' }] })
    expect(worker.transformRequest).toHaveBeenCalledWith('/app/pages/about.vue')
    expect(worker.sent.at(-1)).toEqual({ event: DEV_CLIENT_CSS_EVENT, data: [style] })
  })
})
