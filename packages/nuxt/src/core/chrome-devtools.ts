import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { join, resolve } from 'pathe'
import { joinURL, withoutTrailingSlash } from 'ufo'
import { addDevServerHandler } from '@nuxt/kit'
import { isAllowedDevHost, resolveAllowedHosts, toDevAllowedHosts } from '@nuxt/kit/internal'
import type { Nuxt, RequestEvent } from 'nuxt/schema'

import { isLoopbackAddress } from '../runtime/server/dev/peer.ts'

export const CHROME_DEVTOOLS_ROUTE = '/.well-known/appspecific/com.chrome.devtools.json'

function parseHostname (host: string): string | undefined {
  if (/[\s%/?#@\\]/.test(host)) {
    return undefined
  }
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return undefined
  }
}

function getPeerIP (event: Pick<RequestEvent, 'req'>): string | undefined {
  const request = event.req as Request & { ip?: string, context?: { clientAddress?: string } }
  return request.context?.clientAddress || request.ip || undefined
}

/**
 * Header-based same-origin/allowed-host gate for dev-only handlers.
 * Endpoints that disclose sensitive local state must also require a loopback peer.
 */
export function isLocalDevRequest (event: Pick<RequestEvent, 'req'>, allowedHosts: ReadonlySet<string> | true): boolean {
  const hostHeader = event.req.headers.get('host')
  if (allowedHosts !== true) {
    const host = hostHeader && parseHostname(hostHeader)
    if (!host || !isAllowedDevHost(host, allowedHosts)) {
      return false
    }
  }

  const site = event.req.headers.get('sec-fetch-site')
  if (site !== null) {
    return site === 'same-origin' || site === 'none'
  }

  const initiator = event.req.headers.get('origin') || event.req.headers.get('referer')
  if (!initiator) {
    return true
  }

  try {
    return new URL(initiator).host === hostHeader
  } catch {
    return false
  }
}

/**
 * Format a project root path for Chrome DevTools automatic workspace folders,
 * using UNC paths under WSL / Docker Desktop and backslashes on Windows.
 */
export function toDevToolsPath (path: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const distro = env.WSL_DISTRO_NAME || (env.DOCKER_DESKTOP ? 'docker-desktop-data' : '')
  if (distro && path.startsWith('/')) {
    return `\\\\wsl.localhost\\${distro}${path.replaceAll('/', '\\')}`
  }
  return platform === 'win32' ? path.replaceAll('/', '\\') : path
}

export function createLocalDevGuard (nuxt: Nuxt): (event: Pick<RequestEvent, 'req'>) => boolean {
  let viteAllowedHosts: string[] | true | undefined
  nuxt.hook('vite:serverCreated', (server) => {
    viteAllowedHosts = server.config.server.allowedHosts
  })
  return (event) => {
    const allowedHosts = toDevAllowedHosts(resolveAllowedHosts(nuxt.options, viteAllowedHosts))
    return isLoopbackAddress(getPeerIP(event)) && isLocalDevRequest(event, allowedHosts)
  }
}

export function createChromeDevtoolsHandler (nuxt: Nuxt): (event: RequestEvent) => Promise<string | { workspace: { uuid: string, root: string } }> {
  const isTrustedRequest = createLocalDevGuard(nuxt)

  let projectConfiguration: Promise<{ uuid: string }> | undefined
  const getProjectConfiguration = () => projectConfiguration ??= (async () => {
    const cacheDir = resolve(nuxt.options.rootDir, 'node_modules/.cache/nuxt')
    const file = join(cacheDir, 'chrome-workspace.json')
    const existing = await readFile(file, 'utf-8')
      .then(r => JSON.parse(r) as { uuid?: unknown })
      .catch(() => null)
    if (existing && typeof existing.uuid === 'string') {
      return { uuid: existing.uuid }
    }
    const created = { uuid: randomUUID() }
    await mkdir(cacheDir, { recursive: true })
      .then(() => writeFile(file, JSON.stringify(created), 'utf-8'))
      .catch(() => {})
    return created
  })()

  return async (event) => {
    if (!isTrustedRequest(event)) {
      event.res.status = 403
      return 'Forbidden'
    }
    const config = await getProjectConfiguration()
    return {
      workspace: {
        ...config,
        root: toDevToolsPath(withoutTrailingSlash(nuxt.options.rootDir)),
      },
    }
  }
}

export function setupChromeDevtools (nuxt: Nuxt): void {
  const handler = createChromeDevtoolsHandler(nuxt)
  const routes = new Set([CHROME_DEVTOOLS_ROUTE])
  if (nuxt.options.app.baseURL.startsWith('/')) {
    routes.add(joinURL(nuxt.options.app.baseURL, CHROME_DEVTOOLS_ROUTE))
  }
  for (const route of routes) {
    addDevServerHandler({
      route,
      method: 'GET',
      handler: { nuxt: handler },
    })
  }
}
