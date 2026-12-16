import fs from 'node:fs'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import { dirname, join } from 'pathe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'vite'
import { ViteNodeRunner } from 'vite-node/client'
import { resolveVuePackages } from '@nuxt/kit/internal'
import { VuePackagesPlugin } from '../../nuxt/src/core/plugins/vue-packages.ts'
import { InlinedVuePlugin } from '../src/plugins/inlined-vue.ts'
import { createViteNodeEnvironmentHandlers, ensureVueExternalized, listenAndRestrict, pickSocketPath } from '../src/plugins/vite-node.ts'

const createdDirs: string[] = []

function trackedPick (platform: NodeJS.Platform = process.platform) {
  const info = pickSocketPath(platform)
  if (info.parentDir) {
    createdDirs.push(info.parentDir)
  }
  return info
}

afterEach(() => {
  while (createdDirs.length) {
    const dir = createdDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const realTmpdir = fs.realpathSync(os.tmpdir())

describe('pickSocketPath', () => {
  it.each(['linux', 'darwin'] as const)('uses a filesystem socket on %s, not an abstract namespace socket', (platform) => {
    const { socketPath, parentDir } = trackedPick(platform)
    expect(socketPath.startsWith('\0')).toBe(false)
    expect(parentDir).toBeDefined()
    expect(fs.realpathSync(parentDir!).startsWith(realTmpdir)).toBe(true)
  })

  it('uses a named pipe on Windows', () => {
    const { socketPath, parentDir } = pickSocketPath('win32')
    expect(socketPath.startsWith('\0')).toBe(false)
    expect(socketPath.startsWith('\\\\.\\pipe\\')).toBe(true)
    expect(parentDir).toBeUndefined()
  })

  it('places the socket in a 0700 parent directory on Unix', { skip: process.platform === 'win32' }, () => {
    const { parentDir } = trackedPick()
    const stat = fs.statSync(parentDir!)
    expect(stat.mode & 0o777).toBe(0o700)
  })

  it('falls back to /tmp and stays within the `sun_path` limit when $TMPDIR is too long', { skip: process.platform === 'win32' }, () => {
    const max = process.platform === 'linux' ? 108 : 104
    const longTmpdir = fs.mkdtempSync(join(os.tmpdir(), 'x'.repeat(80)))
    createdDirs.push(longTmpdir)

    const { socketPath, parentDir } = pickSocketPath(process.platform, longTmpdir)
    if (parentDir) {
      createdDirs.push(parentDir)
    }

    expect(parentDir?.startsWith('/tmp/')).toBe(true)
    expect(Buffer.byteLength(socketPath)).toBeLessThanOrEqual(max)
  })
})

describe('listenAndRestrict', () => {
  it.runIf(process.platform !== 'win32')('binds a socket with mode 0600', async () => {
    const { socketPath } = trackedPick()
    const server = net.createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve())
      server.once('error', reject)
      listenAndRestrict(server, socketPath)
    })
    try {
      const stat = fs.statSync(socketPath)
      expect(stat.mode & 0o777).toBe(0o600)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it.runIf(process.platform !== 'win32')('binds with no group/other permission bits before the listening callback fires', () => {
    const { socketPath } = trackedPick()
    const server = net.createServer()
    listenAndRestrict(server, socketPath)
    const stat = fs.statSync(socketPath)
    expect(stat.mode & 0o077).toBe(0)
    server.close()
  })

  it.runIf(process.platform === 'win32')('binds on a Windows named pipe without attempting chmod', async () => {
    const { socketPath } = pickSocketPath('win32')
    const chmodSpy = vi.spyOn(fs, 'chmodSync')
    const server = net.createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('listening', () => resolve())
        server.once('error', reject)
        listenAndRestrict(server, socketPath)
      })
      expect(chmodSpy).not.toHaveBeenCalledWith(socketPath, expect.anything())
    } finally {
      chmodSpy.mockRestore()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe('createViteNodeEnvironmentHandlers', () => {
  const req = createRequire(import.meta.url)
  const vuePkg = req.resolve('vue/package.json')
  const vueDir = dirname(vuePkg)
  const vueReq = createRequire(vuePkg)
  const runtimeDomDir = dirname(vueReq.resolve('@vue/runtime-dom/package.json'))
  const runtimeCoreDir = dirname(createRequire(join(runtimeDomDir, 'package.json')).resolve('@vue/runtime-core/package.json'))
  const reactivityDir = dirname(createRequire(join(runtimeCoreDir, 'package.json')).resolve('@vue/reactivity/package.json'))

  async function setupProject (options: { isolated?: boolean } = {}) {
    const rootDir = await realpath(await mkdtemp(join(os.tmpdir(), 'nuxt-vite-node-env-')))
    createdDirs.push(rootDir)

    await writeFile(join(rootDir, 'package.json'), JSON.stringify({ name: 'test-app', type: 'module' }))

    let appDir = rootDir
    if (options.isolated) {
      const nuxtDir = join(rootDir, 'node_modules/.pnpm/nuxt@1.0.0/node_modules/nuxt')
      appDir = join(nuxtDir, 'dist/app')
      await mkdir(appDir, { recursive: true })
      await writeFile(join(nuxtDir, 'package.json'), JSON.stringify({ name: 'nuxt', type: 'module' }))
      await symlink(vueDir, join(rootDir, 'node_modules/.pnpm/nuxt@1.0.0/node_modules/vue'), 'dir')
    } else {
      await mkdir(join(rootDir, 'node_modules/@vue'), { recursive: true })
      await symlink(vueDir, join(rootDir, 'node_modules/vue'), 'dir')
      await symlink(runtimeDomDir, join(rootDir, 'node_modules/@vue/runtime-dom'), 'dir')
      await symlink(runtimeCoreDir, join(rootDir, 'node_modules/@vue/runtime-core'), 'dir')
      await symlink(reactivityDir, join(rootDir, 'node_modules/@vue/reactivity'), 'dir')
    }

    await mkdir(join(rootDir, 'node_modules/ext-pkg'), { recursive: true })
    await writeFile(join(rootDir, 'node_modules/ext-pkg/package.json'), JSON.stringify({ name: 'ext-pkg', type: 'module', exports: './index.mjs' }))
    await writeFile(join(rootDir, 'node_modules/ext-pkg/index.mjs'), 'export const value = "external-ok"\n')

    await mkdir(join(rootDir, 'node_modules/inlined-pkg/runtime'), { recursive: true })
    await writeFile(join(rootDir, 'node_modules/inlined-pkg/package.json'), JSON.stringify({ name: 'inlined-pkg', type: 'module', exports: './runtime/index.mjs' }))
    await writeFile(join(rootDir, 'node_modules/inlined-pkg/runtime/index.mjs'), 'export const isServer = import.meta.env.SSR\n')

    return { rootDir, appDir }
  }

  async function runEntry (
    project: { rootDir: string, appDir: string },
    code: string,
    ssrOptions: { noExternal?: true | Array<string | RegExp>, external?: string[] } = {},
  ) {
    const entry = join(project.rootDir, 'entry.mjs')
    await writeFile(entry, code)

    const nuxt = {
      options: {
        rootDir: project.rootDir,
        appDir: project.appDir,
        dev: true,
        ssr: true,
        vue: { runtimeCompiler: false },
      },
    } as any
    const vuePackages = resolveVuePackages(nuxt)

    const server = await createServer({
      root: project.rootDir,
      configFile: false,
      logLevel: 'silent',
      resolve: { dedupe: ['vue'] },
      ssr: ssrOptions,
      plugins: [VuePackagesPlugin(vuePackages), InlinedVuePlugin(nuxt)],
      server: { middlewareMode: true, ws: false, watch: null },
    })

    if (vuePackages.dirs.vue) {
      ensureVueExternalized(server.environments.ssr, vuePackages.dirs.vue)
    }

    const fetched: Array<{ id: string, externalize?: string }> = []
    const handlers = createViteNodeEnvironmentHandlers(server.environments.ssr)
    const runner = new ViteNodeRunner({
      root: project.rootDir,
      base: '/',
      resolveId (id, importer) {
        return handlers.resolveId(id, importer)
      },
      async fetchModule (id) {
        const result = await handlers.fetchModule(id)
        fetched.push({ id, externalize: 'externalize' in result ? result.externalize : undefined })
        return result
      },
    })

    try {
      const mod = await runner.executeFile(entry)
      return { mod, fetched }
    } finally {
      await server.close()
    }
  }

  it('externalises vue, @vue/* subpackages, and node_modules deps to share the Node Vue instance', async () => {
    await import('vue/server-renderer')
    const nodeVue = await import('vue')
    const project = await setupProject()

    const { mod, fetched } = await runEntry(project, `
      import { reactive, vShow } from 'vue'
      import { vShow as domVShow } from '@vue/runtime-dom'
      import { effect } from '@vue/reactivity'
      import { value } from 'ext-pkg'
      const state = reactive({ n: 0 })
      let observed = -1
      effect(() => { observed = state.n })
      state.n = 1
      export const vueHasSSR = typeof vShow.getSSRProps === 'function'
      export const domHasSSR = typeof domVShow.getSSRProps === 'function'
      export const sameVShow = vShow === domVShow
      export { observed, vShow, value }
    `)

    expect(mod.vShow).toBe(nodeVue.vShow)
    expect(mod.sameVShow).toBe(true)
    expect(mod.vueHasSSR).toBe(true)
    expect(mod.domHasSSR).toBe(true)
    expect(mod.observed).toBe(1)
    expect(mod.value).toBe('external-ok')
    expect(fetched.find(f => f.id.includes('/vue/index.mjs'))?.externalize).toMatch(/^file:\/\//)
    expect(fetched.find(f => f.id.includes('/@vue/reactivity/'))?.externalize).toMatch(/^file:\/\//)
    expect(fetched.find(f => f.id.includes('/ext-pkg/index.mjs'))?.externalize).toMatch(/^file:\/\//)
  })

  it('shares the Node Vue instance in an isolated pnpm layout without a root vue dependency', async () => {
    await import('vue/server-renderer')
    const nodeVue = await import('vue')
    const project = await setupProject({ isolated: true })

    const { mod, fetched } = await runEntry(project, `
      import { reactive, vShow } from 'vue'
      import { effect } from '@vue/reactivity'
      const state = reactive({ n: 0 })
      let observed = -1
      effect(() => { observed = state.n })
      state.n = 1
      export const vueHasSSR = typeof vShow.getSSRProps === 'function'
      export { observed, vShow }
    `)

    expect(mod.vShow).toBe(nodeVue.vShow)
    expect(mod.vueHasSSR).toBe(true)
    expect(mod.observed).toBe(1)
    expect(fetched.find(f => f.id.includes('/vue/index.mjs'))?.externalize).toMatch(/^file:\/\//)
  })

  it('keeps noExternal packages, transpile path patterns, and query imports inlined', async () => {
    const project = await setupProject()
    const inlinedRuntimeRe = new RegExp(join(project.rootDir, 'node_modules/inlined-pkg/runtime').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

    const { mod, fetched } = await runEntry(project, `
      import { isServer } from 'inlined-pkg'
      import { value } from 'ext-pkg'
      import rawExt from 'ext-pkg?raw'
      export { isServer, value, rawExt }
    `, { noExternal: [inlinedRuntimeRe] })

    expect(mod.isServer).toBe(true)
    expect(mod.value).toBe('external-ok')
    expect(mod.rawExt).toContain('external-ok')
    expect(fetched.find(f => f.id.endsWith('/ext-pkg/index.mjs'))?.externalize).toMatch(/^file:\/\//)
    const inlinedPkg = fetched.find(f => f.id.includes('/inlined-pkg/'))
    expect(inlinedPkg).toBeDefined()
    expect(inlinedPkg?.externalize).toBeUndefined()
    const rawImport = fetched.find(f => f.id.includes('?raw'))
    expect(rawImport).toBeDefined()
    expect(rawImport?.externalize).toBeUndefined()
  })

  it('honours explicit external packages even when noExternal is true', async () => {
    const project = await setupProject()

    const { mod, fetched } = await runEntry(project, `
      import { value } from 'ext-pkg'
      import { isServer } from 'inlined-pkg'
      export { value, isServer }
    `, { noExternal: true, external: ['ext-pkg'] })

    expect(mod.value).toBe('external-ok')
    expect(mod.isServer).toBe(true)
    expect(fetched.find(f => f.id.endsWith('/ext-pkg/index.mjs'))?.externalize).toMatch(/^file:\/\//)
    const inlinedPkg = fetched.find(f => f.id.endsWith('/inlined-pkg/runtime/index.mjs'))
    expect(inlinedPkg).toBeDefined()
    expect(inlinedPkg?.externalize).toBeUndefined()
  })

  it('inlines the bundler build of vue when vue is explicitly noExternal', async () => {
    const project = await setupProject()

    const { mod, fetched } = await runEntry(project, `
      import { reactive, watchEffect } from 'vue'
      const state = reactive({ n: 0 })
      let observed = -1
      watchEffect(() => { observed = state.n }, { flush: 'sync' })
      state.n = 1
      export { observed }
    `, { noExternal: true })

    expect(mod.observed).toBe(1)
    const bundlerBuild = fetched.find(f => f.id.includes('vue.runtime.esm-bundler.js'))
    expect(bundlerBuild).toBeDefined()
    expect(bundlerBuild?.externalize).toBeUndefined()
    expect(fetched.every(f => !f.externalize)).toBe(true)
  })

  it('resolves vue to the bundler build when matched by a path-based noExternal pattern', async () => {
    const project = await setupProject()

    const { mod, fetched } = await runEntry(project, `
      import { reactive, watchEffect } from 'vue'
      const state = reactive({ n: 0 })
      let observed = -1
      watchEffect(() => { observed = state.n }, { flush: 'sync' })
      state.n = 1
      export { observed }
    `, { noExternal: [/\/vue\//] })

    expect(mod.observed).toBe(1)
    const bundlerBuild = fetched.find(f => f.id.includes('vue.runtime.esm-bundler.js'))
    expect(bundlerBuild).toBeDefined()
    expect(bundlerBuild?.externalize).toBeUndefined()
  })
})
