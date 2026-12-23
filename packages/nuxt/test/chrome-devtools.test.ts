import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterAll, describe, expect, it } from 'vitest'
import { runWithNuxtContext } from '@nuxt/kit'
import { kServerApi, toDevAllowedHosts } from '@nuxt/kit/internal'
import type { Nuxt, RequestEvent } from 'nuxt/schema'

import { CHROME_DEVTOOLS_ROUTE, createChromeDevtoolsHandler, isLocalDevRequest, setupChromeDevtools, toDevToolsPath } from '../src/core/chrome-devtools.ts'

function requestEvent (headers: Record<string, string>, ip?: string, clientAddress?: string): RequestEvent {
  const req = new Request(`http://localhost${CHROME_DEVTOOLS_ROUTE}`, { headers })
  if (ip !== undefined) {
    Object.defineProperty(req, 'ip', { value: ip })
  }
  if (clientAddress !== undefined) {
    Object.defineProperty(req, 'context', { value: { clientAddress } })
  }
  return {
    req,
    url: new URL(req.url),
    res: { headers: new Headers() },
    context: {},
  } as RequestEvent
}

describe('isLocalDevRequest', () => {
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1', 'dev.example.com'])
  const allows = (host: string | undefined) => isLocalDevRequest(requestEvent(host === undefined ? {} : { host }), allowedHosts)

  it.for(['localhost', 'localhost:3000', '127.0.0.1:3000', '[::1]', '[::1]:3000', 'dev.example.com:3000'])('allows the `%s` host', (host) => {
    expect(allows(host)).toBe(true)
  })

  it.for([undefined, '', 'evil.com', 'evil.com:3000', '[::2]:3000', '::1', '::1:3000', '[::1', 'localhost@evil.com', 'localhost:3000@evil.com', '[::1]@evil.com', 'evil.com@localhost', 'evil.com@[::1]:3000', 'evil.com#@localhost', 'localhost#@evil.com', 'evil.com\\localhost', 'localhost\\evil.com', 'localhost/evil.com', 'localhost?evil.com', 'local\thost', '%6cocalhost', 'dev.example.com.evil.com'])('rejects the `%s` host', (host) => {
    expect(allows(host)).toBe(false)
  })

  it('allows a same-origin request to the IPv6 loopback', () => {
    expect(isLocalDevRequest(requestEvent({ host: '[::1]:3000', origin: 'http://[::1]:3000' }), allowedHosts)).toBe(true)
  })
})

describe('toDevAllowedHosts', () => {
  it('matches configured hosts in any case', () => {
    const allowedHosts = toDevAllowedHosts(['Dev.Example.org'])
    expect(isLocalDevRequest(requestEvent({ host: 'dev.example.org:3000' }), allowedHosts)).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: 'DEV.EXAMPLE.ORG:3000' }), allowedHosts)).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: 'dev.example.org:3000' }), new Set(['Dev.Example.org']))).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: 'localhost:3000' }), allowedHosts)).toBe(true)
  })

  it('matches a configured host with a leading dot and its subdomains', () => {
    const allowedHosts = toDevAllowedHosts(['.Example.test'])
    expect(isLocalDevRequest(requestEvent({ host: 'example.test:3000' }), allowedHosts)).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: 'foo.example.test:3000' }), allowedHosts)).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: 'fooexample.test:3000' }), allowedHosts)).toBe(false)
    expect(isLocalDevRequest(requestEvent({ host: 'example.test.evil.com' }), allowedHosts)).toBe(false)
  })

  it('matches a bracketed IPv6 host', () => {
    const allowedHosts = toDevAllowedHosts(['[2001:DB8::1]'])
    expect(isLocalDevRequest(requestEvent({ host: '[2001:db8::1]:3000' }), allowedHosts)).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: '[2001:db8::1]:3000' }), new Set(['[2001:DB8::1]']))).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: '[2001:db8::2]:3000' }), allowedHosts)).toBe(false)
  })

  it('allows every host when any host is allowed', () => {
    const allowedHosts = toDevAllowedHosts(true)
    expect(allowedHosts).toBe(true)
    expect(isLocalDevRequest(requestEvent({ host: 'any.example.org:3000' }), allowedHosts)).toBe(true)
  })
})

describe('toDevToolsPath', () => {
  it('keeps POSIX paths unchanged outside WSL and Docker Desktop', () => {
    expect(toDevToolsPath('/home/user/project', {}, 'linux')).toBe('/home/user/project')
  })

  it('converts slashes on Windows', () => {
    expect(toDevToolsPath('C:/Users/dev/project', {}, 'win32')).toBe('C:\\Users\\dev\\project')
  })

  it('formats WSL and Docker Desktop paths as UNC paths', () => {
    expect(toDevToolsPath('/home/user/project', { WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\user\\project')
    expect(toDevToolsPath('/workspace/app', { DOCKER_DESKTOP: '1' }, 'linux')).toBe('\\\\wsl.localhost\\docker-desktop-data\\workspace\\app')
  })
})

describe('createChromeDevtoolsHandler', () => {
  const dirs: string[] = []

  afterAll(() => Promise.all(dirs.map(dir => rm(dir, { recursive: true, force: true }))))

  async function createHandler (options: { allowedHosts?: string[] | true, viteAllowedHosts?: string[] | true } = {}) {
    const rootDir = await mkdtemp(join(tmpdir(), 'nuxt-chrome-devtools-'))
    dirs.push(rootDir)
    let onServerCreated: ((server: { config: { server: { allowedHosts: string[] | true } } }) => void) | undefined
    const nuxt = {
      options: {
        rootDir,
        devServer: { allowedHosts: options.allowedHosts },
        vite: {},
      },
      hook: (name: string, fn: typeof onServerCreated) => {
        if (name === 'vite:serverCreated') {
          onServerCreated = fn
        }
      },
    } as unknown as Nuxt
    const handler = createChromeDevtoolsHandler(nuxt)
    if (options.viteAllowedHosts !== undefined) {
      onServerCreated?.({ config: { server: { allowedHosts: options.viteAllowedHosts } } })
    }
    return { rootDir, handler }
  }

  it('rejects non-loopback peers even when Host is loopback', async () => {
    const { handler } = await createHandler()
    const event = requestEvent({ host: 'localhost:3000' }, '192.168.0.31')
    expect(await handler(event)).toBe('Forbidden')
    expect(event.res.status).toBe(403)
  })

  it('rejects cross-site browser requests from a loopback peer', async () => {
    const { handler } = await createHandler()
    const event = requestEvent({ 'host': 'localhost:3000', 'sec-fetch-site': 'cross-site' }, '127.0.0.1')
    expect(await handler(event)).toBe('Forbidden')
    expect(event.res.status).toBe(403)
  })

  it('returns workspace root and persists a stable UUID for local requests', async () => {
    const { rootDir, handler } = await createHandler()
    const first = requestEvent({ 'host': 'localhost:3000', 'sec-fetch-site': 'none' }, '127.0.0.1')
    const firstBody = await handler(first)
    expect(firstBody).toEqual({
      workspace: {
        uuid: expect.stringMatching(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/),
        root: toDevToolsPath(rootDir),
      },
    })

    const persisted = JSON.parse(await readFile(join(rootDir, 'node_modules/.cache/nuxt/chrome-workspace.json'), 'utf-8'))
    expect(persisted).toEqual({ uuid: (firstBody as { workspace: { uuid: string } }).workspace.uuid })

    const second = requestEvent({ 'host': 'localhost:3000', 'sec-fetch-site': 'same-origin' }, '::1')
    expect(await handler(second)).toEqual(firstBody)

    const restartedHandler = createChromeDevtoolsHandler({
      options: { rootDir, devServer: {}, vite: {} },
      hook: () => {},
    } as unknown as Nuxt)
    expect(await restartedHandler(requestEvent({ host: 'localhost:3000' }, '127.0.0.1'))).toEqual(firstBody)
  })

  it('honours allowed hosts from `vite:serverCreated` and `req.context.clientAddress`', async () => {
    const { handler } = await createHandler({ viteAllowedHosts: ['dev.example.test'] })
    const event = requestEvent({ host: 'dev.example.test:3000' }, '192.168.0.31', '127.0.0.1')
    expect(await handler(event)).toMatchObject({ workspace: { uuid: expect.any(String) } })
  })
})

describe('setupChromeDevtools', () => {
  it('registers portable GET dev server handlers for root and baseURL', () => {
    const nuxt = {
      options: {
        rootDir: '/app',
        app: { baseURL: '/base/' },
        devServer: {},
        devServerHandlers: [],
        server: { builder: '@nuxt/vite-server' },
        vite: {},
      },
      hook: () => {},
    } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => setupChromeDevtools(nuxt))

    expect(nuxt.options.devServerHandlers.map(entry => ({
      route: entry.route,
      method: entry.method,
      api: (entry as unknown as Record<symbol, unknown>)[kServerApi],
    }))).toEqual([
      { route: CHROME_DEVTOOLS_ROUTE, method: 'GET', api: 'nuxt' },
      { route: `/base${CHROME_DEVTOOLS_ROUTE}`, method: 'GET', api: 'nuxt' },
    ])
  })
})
