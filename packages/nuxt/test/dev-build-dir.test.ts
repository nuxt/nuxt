import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { join } from 'pathe'
import type { Nuxt, RequestEvent } from 'nuxt/schema'
import { createBuildDirHandler, handleBuildDirRequest } from '../src/core/dev-build-dir.ts'

let rootDir: string
let buildDir: string
let nuxt: Nuxt

function createFakeNuxt (overrides?: { allowedHosts?: string[] | true, onViteServerCreated?: (fn: (server: { config: { server: { allowedHosts?: string[] | true } } }) => void) => void }) {
  const nitroVfs = new Map([
    ['#nitro/virtual/app', 'export const app = {}'],
    ['#nitro/virtual/runtime-config', 'export const runtimeConfig = {"appSecret":"secret"}'],
    ['#internal/nuxt/runtime-config-schema', 'export const runtimeConfig = {"appSecret":"secret"}'],
    ['virtual:nuxt-vite-server/runtime-config', 'export const useRuntimeConfig = () => ({"appSecret":"secret"})'],
  ])
  return {
    _version: '5.0.0',
    hook: (name: string, fn: (server: any) => void) => {
      if (name === 'vite:serverCreated') {
        overrides?.onViteServerCreated?.(fn)
      }
      return () => {}
    },
    options: {
      rootDir,
      buildDir,
      devServer: { url: 'http://localhost:3000/', allowedHosts: overrides?.allowedHosts },
    },
    vfs: {
      [join(buildDir, 'routes.mjs')]: 'export default []',
      '#build/routes.mjs': 'export default []',
      '#build/content/manifest.mjs': 'export const manifest = {}',
      '#build/layouts.mjs': 'export default {}',
      '/project/virtual-plugin.mjs': 'export default () => {}',
    },
    apps: {
      default: {
        templates: [
          { filename: 'content/manifest.mjs', _path: '/project/node_modules/@nuxt/content/dist/module.mjs' },
          { filename: 'layouts.mjs' },
        ],
      },
    },
    _vfsSources: [{
      keys: () => nitroVfs.keys(),
      read: (id: string) => nitroVfs.get(id),
    }],
  } as unknown as Nuxt
}

function createRequestEvent (options: { url?: string, method?: string, ip?: string, clientAddress?: string, headers?: Record<string, string> } = {}) {
  const req = Object.assign(
    new Request(options.url ?? 'http://localhost:3000/.nuxt/routes.mjs', {
      method: options.method ?? 'GET',
      headers: options.headers ?? { host: 'localhost:3000' },
    }),
    options.ip !== undefined ? { ip: options.ip } : {},
    options.clientAddress !== undefined ? { context: { clientAddress: options.clientAddress } } : {},
  )
  return { req, url: new URL(req.url), res: { headers: new Headers() }, context: {} } as unknown as RequestEvent
}

beforeAll(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'nuxt-dev-build-dir-'))
  buildDir = join(rootDir, '.nuxt')
  await Promise.all([
    mkdir(join(buildDir, 'types'), { recursive: true }),
    mkdir(join(buildDir, 'dist/server'), { recursive: true }),
    mkdir(join(buildDir, 'dev'), { recursive: true }),
    mkdir(join(buildDir, 'prerender'), { recursive: true }),
    mkdir(join(buildDir, 'manifest'), { recursive: true }),
  ])
  await Promise.all([
    writeFile(join(buildDir, 'tsconfig.json'), '{}'),
    writeFile(join(buildDir, 'types/app.config.d.ts'), 'export {}'),
    writeFile(join(buildDir, 'plugin#one.mjs'), 'export default 1'),
    writeFile(join(buildDir, 'dist/server/server.mjs'), ''),
    writeFile(join(buildDir, 'dev/index.mjs'), 'const runtimeConfig = { appSecret: "secret" }'),
    writeFile(join(buildDir, 'dev/index.mjs.map'), '{}'),
    writeFile(join(buildDir, 'prerender/index.mjs'), 'const runtimeConfig = { appSecret: "secret" }'),
    writeFile(join(rootDir, '.env'), 'SECRET=1'),
    writeFile(join(buildDir, 'app-secret'), 'a'.repeat(64)),
    writeFile(join(buildDir, 'manifest/latest.json'), '{}'),
    writeFile(join(buildDir, 'nuxt.lock'), '{}'),
  ])
  await Promise.all([
    symlink(join(rootDir, '.env'), join(buildDir, 'env-link')),
    symlink(join(buildDir, 'app-secret'), join(buildDir, 'secret-link')),
  ])
  nuxt = createFakeNuxt()
})

afterAll(async () => {
  await rm(rootDir, { recursive: true, force: true })
})

describe('dev build directory at /.nuxt/', () => {
  it('lists files on disk and in memory as markdown, grouped by what adds them', async () => {
    const response = await handleBuildDirRequest(nuxt, '/.nuxt/')
    expect(response?.type).toBe('text/markdown; charset=utf-8')
    expect(response?.body).toContain('Append a path to this URL')
    expect(response?.body).toContain('- nuxt: layouts.mjs\n- @nuxt/content: content/manifest.mjs\n- unknown: routes.mjs\n')
    expect(response?.body).toContain('## On disk\n\n- plugin#one.mjs, tsconfig.json, types/app.config.d.ts\n')
    expect(response?.body).toContain('- #nitro/virtual/app, /project/virtual-plugin.mjs\n')
    for (const unlisted of ['dist/', 'dev/', 'prerender/', 'manifest/', 'nuxt.lock']) {
      expect(response?.body).not.toContain(unlisted)
    }
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/manifest/latest.json')).toMatchObject({ status: 200, body: '{}' })
  })

  it('serves markdown as plain text for browsers', async () => {
    const response = await handleBuildDirRequest(nuxt, '/.nuxt/', 'text/html,*/*')
    expect(response?.type).toBe('text/plain; charset=utf-8')
  })

  it('lists a subdirectory with or without a trailing slash', async () => {
    for (const pathname of ['/.nuxt/content/', '/.nuxt/content']) {
      const response = await handleBuildDirRequest(nuxt, pathname)
      expect(response?.body).toContain('# `/.nuxt/content/`')
      expect(response?.body).toContain('- @nuxt/content: content/manifest.mjs\n')
      expect(response?.body).not.toContain('routes.mjs')
    }
    const ids = await handleBuildDirRequest(nuxt, '/.nuxt/@id/')
    expect(ids?.status).toBe(200)
    expect(ids?.body).toContain('#nitro/virtual/app')
  })

  it('returns a file as plain text, wherever it lives', async () => {
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/routes.mjs')).toMatchObject({ status: 200, type: 'text/plain; charset=utf-8', body: 'export default []' })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/types/../routes.mjs')).toMatchObject({ status: 200, body: 'export default []' })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/types/app.config.d.ts')).toMatchObject({ status: 200, body: 'export {}' })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/plugin%23one.mjs')).toMatchObject({ status: 200, body: 'export default 1' })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/@id/%23nitro%2Fvirtual%2Fapp')).toMatchObject({ status: 200, body: 'export const app = {}' })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/missing.mjs')).toMatchObject({ status: 404 })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/@id/toString')).toMatchObject({ status: 404 })
    expect(await handleBuildDirRequest(nuxt, '/.nuxt/@id/constructor')).toMatchObject({ status: 404 })
  })

  it('returns JSON when accept includes application/json', async () => {
    const listing = JSON.parse((await handleBuildDirRequest(nuxt, '/.nuxt/', 'application/json'))!.body)
    expect(listing.entries).toContainEqual({ path: 'routes.mjs', virtual: true })
    expect(listing.entries).toContainEqual({ path: '@id/%23nitro%2Fvirtual%2Fapp', virtual: true })
    const file = JSON.parse((await handleBuildDirRequest(nuxt, '/.nuxt/content/manifest.mjs', 'application/json'))!.body)
    expect(file).toEqual({ path: 'content/manifest.mjs', virtual: true, source: '@nuxt/content', content: 'export const manifest = {}' })
    const normalized = JSON.parse((await handleBuildDirRequest(nuxt, '/.nuxt/types/../routes.mjs', 'application/json'))!.body)
    expect(normalized).toEqual({ path: 'routes.mjs', virtual: true, content: 'export default []' })
  })

  it('prefers virtual content while marking a file that also exists on disk as on disk', async () => {
    const overlapping = createFakeNuxt()
    overlapping.vfs['#build/tsconfig.json'] = ''

    const response = await handleBuildDirRequest(overlapping, '/.nuxt/tsconfig.json', 'application/json')
    expect(response?.status).toBe(200)
    expect(JSON.parse(response!.body)).toEqual({ path: 'tsconfig.json', virtual: false, content: '' })

    const listing = JSON.parse((await handleBuildDirRequest(overlapping, '/.nuxt/', 'application/json'))!.body)
    expect(listing.entries.filter((entry: { path: string }) => entry.path === 'tsconfig.json')).toEqual([
      { path: 'tsconfig.json', virtual: false },
    ])
  })

  it('blocks path traversal, symlinks, private files and server bundles', async () => {
    const privateNuxt = createFakeNuxt()
    for (const path of ['app-secret', 'APP-SECRET', 'dev/index.mjs', 'DEV/index.mjs', 'prerender/index.mjs']) {
      for (const id of ['#build/' + path, join(buildDir, path)]) {
        privateNuxt.vfs[id] = 'PRIVATE_VIRTUAL_CONTENT'
      }
    }

    for (const pathname of [
      '/.nuxt/%2e%2e/.env',
      '/.nuxt/env-link',
      '/.nuxt/secret-link',
      '/.nuxt/app-secret',
      '/.nuxt/types/../app-secret',
      '/.nuxt/APP-SECRET',
      '/.nuxt/dev/index.mjs',
      '/.nuxt/dev/index.mjs.map',
      '/.nuxt/DEV/index.mjs',
      '/.nuxt/dev/',
      '/.nuxt/prerender/index.mjs',
      '/.nuxt/@id/%23nitro%2Fvirtual%2Fruntime-config',
      '/.nuxt/@id/' + encodeURIComponent('#internal/nuxt/runtime-config-schema'),
      '/.nuxt/@id/' + encodeURIComponent('virtual:nuxt-vite-server/runtime-config'),
      '/.nuxt/@id/' + encodeURIComponent('#build/app-secret'),
      '/.nuxt/@id/' + encodeURIComponent('#build/dev/index.mjs'),
      '/.nuxt/@id/' + encodeURIComponent(join(buildDir, 'dev/index.mjs')),
      '/.nuxt/@id/' + encodeURIComponent('#build/DEV/index.mjs'),
    ]) {
      expect(await handleBuildDirRequest(privateNuxt, pathname), pathname).toMatchObject({ status: 404 })
    }
    expect(await handleBuildDirRequest(privateNuxt, '/.nuxt/%E0%A4%A')).toMatchObject({ status: 400 })
    expect(await handleBuildDirRequest(privateNuxt, '/.nuxt/@id/%E0%A4%A')).toMatchObject({ status: 400 })

    const markdown = (await handleBuildDirRequest(privateNuxt, '/.nuxt/'))?.body
    const json = (await handleBuildDirRequest(privateNuxt, '/.nuxt/', 'application/json'))?.body
    for (const secret of ['app-secret', 'APP-SECRET', 'runtime-config', 'dev/index.mjs', 'DEV/index.mjs', 'prerender/index.mjs', 'env-link', 'secret-link']) {
      expect(markdown).not.toContain(secret)
      expect(json).not.toContain(secret)
    }
  })

  it('enforces loopback peer, allowed hosts, same-origin checks and read-only methods', async () => {
    const handler = createBuildDirHandler(nuxt)

    const response = await handler(createRequestEvent({ ip: '127.0.0.1' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('export default []')

    expect((await handler(createRequestEvent({ ip: '::ffff:127.0.0.1' }))).status).toBe(200)
    expect((await handler(createRequestEvent({ clientAddress: '127.0.0.1' }))).status).toBe(200)
    expect((await handler(createRequestEvent({ ip: '192.168.1.2' }))).status).toBe(403)
    expect((await handler(createRequestEvent({ ip: '127.0.0.1', headers: {} }))).status).toBe(403)
    expect((await handler(createRequestEvent({ ip: '127.0.0.1', headers: { host: 'evil.com:3000' } }))).status).toBe(403)
    expect((await handler(createRequestEvent({ ip: '127.0.0.1', headers: { 'host': 'localhost:3000', 'sec-fetch-site': 'cross-site' } }))).status).toBe(403)

    const head = await handler(createRequestEvent({ ip: '127.0.0.1', method: 'HEAD' }))
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await handler(createRequestEvent({ ip: '127.0.0.1', method: 'POST' }))).status).toBe(405)

    let triggerViteServerCreated: ((server: { config: { server: { allowedHosts?: string[] | true } } }) => void) | undefined
    const customHostHandler = createBuildDirHandler(createFakeNuxt({
      allowedHosts: ['.example.com'],
      onViteServerCreated: (fn) => { triggerViteServerCreated = fn },
    }))
    expect((await customHostHandler(createRequestEvent({ ip: '127.0.0.1', headers: { host: 'dev.example.com:3000' } }))).status).toBe(200)
    expect((await customHostHandler(createRequestEvent({ ip: '192.168.1.2', headers: { host: 'dev.example.com:3000' } }))).status).toBe(403)
    expect((await customHostHandler(createRequestEvent({ ip: '127.0.0.1', headers: { host: 'vite.test:3000' } }))).status).toBe(403)
    triggerViteServerCreated?.({ config: { server: { allowedHosts: ['vite.test'] } } })
    expect((await customHostHandler(createRequestEvent({ ip: '127.0.0.1', headers: { host: 'vite.test:3000' } }))).status).toBe(200)
  })
})
