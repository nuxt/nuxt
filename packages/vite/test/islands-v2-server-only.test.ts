import { Buffer } from 'node:buffer'
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'pathe'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Component, Nuxt, NuxtPage } from '@nuxt/schema'
import { parseSync } from 'rolldown/utils'
import type { Plugin } from 'vite'
import { IslandsV2Plugins } from '../src/plugins/islands-v2'
import type { IslandsV2Registry } from '../src/plugins/islands-v2/manifest'
import { islandsV2ServerOnlyPlugin } from '../src/plugins/islands-v2/server-only'

const root = join(fileURLToPath(new URL('./.tmp/islands-v2-server-only', import.meta.url)))
const components = join(root, 'components')
const secret = join(components, 'Secret.server.vue')
const barrel = join(components, 'index.ts')
const wrapper = join(components, 'Wrapper.vue')
const counter = join(components, 'Counter.vue')
const serverPage = join(root, 'pages/admin.server.vue')
const islandAll = join(components, 'Extended.vue')
const dual = join(components, 'Dual.vue')

const SECRET_SOURCE = '<script setup>const token = "TOPSECRET"</script>'

type Graph = Record<string, string[]>

beforeAll(() => {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(join(root, 'pages'), { recursive: true })
  mkdirSync(components, { recursive: true })
  for (const file of [barrel, wrapper, counter, serverPage, islandAll, dual]) { writeFileSync(file, '') }
  writeFileSync(secret, SECRET_SOURCE)
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('islandsV2ServerOnlyPlugin', () => {
  it.each([
    [
      'in a client build reached from a target',
      { serverOnly: [secret], targets: [wrapper], graph: { [barrel]: [secret], [wrapper]: [barrel] } },
      `\`components/Secret.server.vue\` is server-only and cannot load on the client; it is imported by \`components/index.ts\`, reached from the v-load-client target \`components/Wrapper.vue\`.`,
      ['?vue&type=script&setup=true&lang.ts', '?raw'],
    ],
    [
      'in dev through the module graph',
      { serverOnly: [secret], targets: [barrel], graph: { [barrel]: [secret] }, dev: true },
      'it is imported by the v-load-client target `components/index.ts`.',
      [],
    ],
    [
      'outside v-load-client targets',
      { serverOnly: [secret], graph: { [counter]: [secret] } },
      'cannot load on the client; it is imported by `components/Counter.vue`.',
      [],
    ],
    [
      'without anything pulling it in',
      { serverOnly: [secret] },
      '`components/Secret.server.vue` is server-only and cannot load on the client. Server components and server pages only render on the server',
      [],
    ],
  ])('refuses a server-only file %s, naming what pulls it in', async (_, options, message, subRequests) => {
    const { load } = setup(options)
    await expect(load(secret)).rejects.toThrow(message)
    for (const query of subRequests) {
      await expect(load(`${secret}${query}`)).rejects.toThrow('is server-only')
    }
  })

  it('loads the server component wrapper, page macros of server pages and style blocks, which carry none of its code', async () => {
    const { load } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    await expect(load(`${secret}?nuxt_component=server&nuxt_component_name=Secret&nuxt_component_export=default`)).resolves.toBeUndefined()
    await expect(load(`${secret}?nuxt_component=server,async&nuxt_component_name=Secret&nuxt_component_export=default`)).resolves.toBeUndefined()
    await expect(load(`${serverPage}?macro=true`)).resolves.toBeUndefined()
    await expect(load(`${secret}?vue&type=style&index=0&lang.css`)).resolves.toBeUndefined()
    await expect(load(`${secret}?vue&type=style&index=1&scoped=7ba5bd90&lang.scss`)).resolves.toBeUndefined()
    await expect(load(`${secret}?direct&vue&type=style&index=0&lang.css`)).resolves.toBeUndefined()
  })

  it('refuses the page macro of a server component, which no plugin strips down', async () => {
    const { load } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    await expect(load(`${secret}?macro=true`)).rejects.toThrow('`components/Secret.server.vue` is server-only')
    await expect(load(`${secret}?macro=true&vue&type=script&setup=true&lang.ts`)).rejects.toThrow('is server-only')
  })

  it('loads blocks with the other attributes plugin-vue adds to their query', async () => {
    const { load } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    await expect(load(`${serverPage}?macro=true&vue&type=script&setup=true&vapor&lang.ts`)).resolves.toBeUndefined()
    // As plugin-vue encodes it, and as the dev server decodes it.
    await expect(load(`${secret}?vue&type=style&index=1&media=print%20and%20(min-width%3A%201px)&lang.css`)).resolves.toBeUndefined()
  })

  it.each([
    ['a bare `macro` key', '?macro'],
    ['`macro` with a raw query', '?macro=true&raw'],
    ['a macro template block, which the page meta plugin skips', '?macro=true&vue&type=template&lang.js'],
    ['a wrapper without its name and export', '?nuxt_component=server'],
    ['a client wrapper, which imports the file itself', '?nuxt_component=client&nuxt_component_name=Secret&nuxt_component_export=default'],
    ['an unknown wrapper mode', '?nuxt_component=other&nuxt_component_name=Secret&nuxt_component_export=default'],
    ['a wrapper with a raw query', '?nuxt_component=server&nuxt_component_name=Secret&nuxt_component_export=default&raw'],
    ['a raw style block', '?vue&type=style&raw'],
    ['a style block with a url query', '?vue&type=style&index=0&lang.css&url'],
    ['a duplicated `type` key', '?vue&type=style&index=0&lang.css&type=template'],
    ['a style block with a second query', '?vue&type=style&index=0&lang.css?raw'],
    ['an encoded raw query', '?vue&type=style&index=0&lang.css&r%61w'],
    ['an encoded attribute key', '?vue&type=style&index=0&d%61ta&lang.css'],
    ['a script block outside page meta', '?vue&type=script&setup=true&lang.ts'],
  ])('refuses %s', async (_, query) => {
    const { load } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    await expect(load(`${secret}${query}`)).rejects.toThrow('is server-only')
    await expect(load(`${serverPage}${query}`)).rejects.toThrow('is server-only')
  })

  const keys = ['raw', 'url', 'worker', 'src', 'type', 'nuxt_component']
  it.each(keys)('refuses `%s` as a block attribute, however it is spelled', async (key) => {
    const { load } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    for (const attribute of [key, `${key}=1`, `data-x=%26${key}`]) {
      // After another attribute, as `scoped=<id>` right after the index
      // is the scope plugin-vue adds.
      await expect(load(`${secret}?vue&type=style&index=0&data-y&${attribute}&lang.css`)).rejects.toThrow('is server-only')
      await expect(load(`${serverPage}?macro=true&vue&type=script&setup=true&${attribute}&lang.ts`)).rejects.toThrow('is server-only')
    }
  })

  it('loads the page meta module of a server page without its map, which may carry the page', async () => {
    const { transform } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    const macro = `${serverPage}?macro=true`
    for (const code of [
      'const __nuxt_page_meta = { layout: "x" }\nexport default __nuxt_page_meta',
      'let __nuxt_page_meta\ntry {\n__nuxt_page_meta = {}\n} catch (error) {}\nexport default __nuxt_page_meta\nif (import.meta.hot) {}',
      `export { default } from "${serverPage}?macro=true&vue&type=script&setup=true&lang.ts"`,
    ]) {
      expect(await transform(macro, code)).toEqual({ code, map: { mappings: '' } })
    }
    expect(await transform(`${counter}?macro=true`, 'export default {}')).toBeUndefined()
    expect(await transform(`${serverPage}?macro=true&raw`, 'export default {}')).toBeUndefined()
  })

  it('refuses a page macro module that the page meta plugin left as the page itself', async () => {
    const { transform } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    const macro = `${serverPage}?macro=true`
    const page = '// __nuxt_page_meta\nconst SECRET = 1\nconst _sfc_main = { setup: () => SECRET }\nexport default _sfc_main'
    await expect(transform(macro, page)).rejects.toThrow('`pages/admin.server.vue` is server-only and cannot load on the client; its page meta module still holds the page itself')
    await expect(transform(`${macro}&vue&type=script&setup=true&lang.ts`, page)).rejects.toThrow('its page meta module still holds the page itself')
    await expect(transform(macro, `export { default, SECRET } from "./other.js"`)).rejects.toThrow('its page meta module still holds the page itself')
    // The page meta plugin leaves the re-export of a whole module as it is.
    await expect(transform(macro, `export { default } from "../views/Impl.vue"`)).rejects.toThrow('its page meta module still holds the page itself')
  })

  it('drops the map of server-only style blocks, which carries the whole file', async () => {
    const { transformStyle } = setup({ serverOnly: [secret] })
    expect(await transformStyle(`${secret}?vue&type=style&index=0&scoped=7ba5bd90&lang.css`, '.a {}')).toEqual({ code: '.a {}', map: { mappings: '' } })
    expect(await transformStyle(`${secret}?direct&vue&type=style&index=0&lang.module.css`, '.a {}')).toEqual({ code: '.a {}', map: { mappings: '' } })
    expect(await transformStyle(`${counter}?vue&type=style&index=0&lang.css`, '.a {}')).toBeUndefined()
  })

  it('refuses a server-only file behind a hash, as Vite reads the file without it', async () => {
    const logic = join(components, 'Logic.server.js')
    writeFileSync(logic, 'export const token = "TOPSECRET"')
    const { load } = setup({ serverOnly: [secret, logic] })
    await expect(load(`${secret}#x?raw`)).rejects.toThrow('`components/Secret.server.vue` is server-only')
    await expect(load(`${secret}#x`)).rejects.toThrow('is server-only')
    await expect(load(`${logic}#x`)).rejects.toThrow('`components/Logic.server.js` is server-only')
  })

  it('refuses a server-only file behind a hash with a query that carries no code, as Vite still reads it when no plugin takes the query', async () => {
    const logic = join(components, 'Logic.server.js')
    writeFileSync(logic, 'export const token = "TOPSECRET"')
    const { load } = setup({ serverOnly: [secret, logic, serverPage], pages: [serverPage] })
    // Nuxt ignores `**/-*.*` by default, so the wrapper plugin skips this id.
    await expect(load(`${logic}#/-a.b?nuxt_component=server&nuxt_component_name=X&nuxt_component_export=default`)).rejects.toThrow('`components/Logic.server.js` is server-only')
    await expect(load(`${serverPage}#x?macro=true`)).rejects.toThrow('`pages/admin.server.vue` is server-only')
  })

  it('goes by the full name of a path holding a hash', async () => {
    const hashedRoot = join(root, 'dir#1')
    const component = join(hashedRoot, 'components/Secret.server.vue')
    const page = join(hashedRoot, 'pages/admin.server.vue')
    const hashed = join(components, 'Hashed#1.server.vue')
    const plain = join(components, 'Plain#1.vue')
    mkdirSync(join(hashedRoot, 'components'), { recursive: true })
    mkdirSync(join(hashedRoot, 'pages'), { recursive: true })
    writeFileSync(component, SECRET_SOURCE)
    writeFileSync(page, '')
    writeFileSync(hashed, '')
    writeFileSync(plain, '')
    const { load } = setup({ serverOnly: [component, page, secret, hashed], pages: [page] })
    await expect(load(`${component}?nuxt_component=server&nuxt_component_name=Secret&nuxt_component_export=default`)).resolves.toBeUndefined()
    await expect(load(`${component}?vue&type=style&index=0&lang.css`)).resolves.toBeUndefined()
    await expect(load(`${page}?macro=true`)).resolves.toBeUndefined()
    await expect(load(component)).rejects.toThrow('`dir#1/components/Secret.server.vue` is server-only')
    await expect(load(`${component}?raw`)).rejects.toThrow('is server-only')
    await expect(load(hashed)).rejects.toThrow('`components/Hashed#1.server.vue` is server-only')
    await expect(load(`${hashed}?raw`)).rejects.toThrow('is server-only')
    await expect(load(`${hashed}?nuxt_component=server&nuxt_component_name=Hashed&nuxt_component_export=default`)).resolves.toBeUndefined()
    await expect(load(plain)).resolves.toBeUndefined()
    await expect(load(`${plain}?raw`)).resolves.toBeUndefined()
  })

  it('refuses a server-only file behind a drive-relative id, which Node reads from the current directory of its drive', async ({ skip }) => {
    if (process.platform !== 'win32') { skip() }
    const cwd = process.cwd()
    const drive = secret.slice(0, 2)
    const { load } = setup({ serverOnly: [secret] })
    if (cwd.slice(0, 2).toLowerCase() === drive.toLowerCase()) {
      await expect(load(`${drive}${relative(cwd, secret)}`)).rejects.toThrow('`components/Secret.server.vue` is server-only')
      await expect(load(`${drive}${relative(cwd, secret)}?raw`)).rejects.toThrow('is server-only')
    }
    // As Vite resolves `/@id/C:/path/to/file`, relative to the root of the drive here.
    process.chdir(`${drive}/`)
    try {
      await expect(load(`${drive}${secret.slice(3)}`)).rejects.toThrow('`components/Secret.server.vue` is server-only')
      await expect(load(`${drive}${secret.slice(3)}?raw`)).rejects.toThrow('is server-only')
    } finally {
      process.chdir(cwd)
    }
  })

  it('refuses a server-only file behind names with trailing dots or spaces, which Windows drops', async ({ skip }) => {
    const { load } = setup({ serverOnly: [secret, serverPage] })
    await expect(load(`${counter}.`)).resolves.toBeUndefined()
    await expect(load(`${counter}.?raw`)).resolves.toBeUndefined()
    if (process.platform !== 'win32') {
      await expect(load(`${secret}.`)).resolves.toBeUndefined()
      await expect(load(`${secret} `)).resolves.toBeUndefined()
      skip()
    }
    const ids = [
      `${secret}.`,
      `${secret} `,
      join(`${components}.`, 'Secret.server.vue'),
    ]
    for (const id of ids) {
      await expect(load(id), id).rejects.toThrow('is server-only')
      await expect(load(`${id}?raw`), id).rejects.toThrow('is server-only')
    }
  })

  it('refuses every device path while the app has server-only files, without looking it up', async () => {
    const { load } = setup({ serverOnly: [secret, serverPage], pages: [serverPage] })
    const backslashed = counter.replaceAll('/', '\\')
    const ids = [
      `//./${counter}`,
      `//?/${counter}`,
      `\\??\\${backslashed}`,
      `/\\./${counter}`,
    ]
    for (const id of ids) {
      for (const query of ['', '?raw']) {
        await expect(load(`${id}${query}`), `${id}${query}`).rejects.toThrow('starts with a Windows device prefix')
      }
    }
  })

  it('names a refused device path without its query or control characters, and keeps the message short', async () => {
    const { load } = setup({ serverOnly: [secret] })
    await expect(load(`//?/${counter}?raw#x`)).rejects.toThrow(`\`//?/${counter}\` starts with a Windows device prefix (\`//./\`, \`//?/\` or \`\\??\\\`), which Nuxt does not load on the client while the app has server components or server pages.`)
    await expect(load(`//./${counter}#x?raw`)).rejects.toThrow(`\`//./${counter}\` starts with a Windows device prefix`)
    await expect(load(`\\??\\${counter}?raw`)).rejects.toThrow(`\`\\??\\${counter}\` starts with a Windows device prefix`)
    await expect(load('//./a\nb\rc\u001B[31md\0.js')).rejects.toThrow('`//./abc[31md.js` starts with a Windows device prefix')
    const error = await load(`//./${'a'.repeat(8192)}`).catch((error: Error) => error)
    expect((error as Error).message.length).toBeLessThan(400)
    expect((error as Error).message).toContain(`${'a'.repeat(10)}...\``)
  })

  it('leaves UNC paths, protocol-relative URLs and near misses to the other checks', async () => {
    spyRealPath()
    const { load } = setup({ serverOnly: [secret] })
    const ids = [
      '//server/share/x.js',
      '//cdn.example.com/x.js',
      '//?x/y.js',
    ]
    for (const id of ids) {
      await expect(load(id), id).resolves.toBeUndefined()
    }
  })

  it('does no file system work for plain ids when the app has no server-only files', async () => {
    const realPath = spyRealPath()
    const { load, transform, transformStyle, generateBundle } = setup({ serverOnly: [] })
    for (let index = 0; index < 2; index++) {
      await expect(load(join(components, `File${index}.vue`))).resolves.toBeUndefined()
    }
    await expect(load(`${counter}?raw`)).resolves.toBeUndefined()
    await expect(load(`${counter}#x?raw`)).resolves.toBeUndefined()
    expect(await transform(`${counter}?macro=true`, 'export default {}')).toBeUndefined()
    expect(await transformStyle(`${counter}?vue&type=style&index=0&lang.css`, '.a {}')).toBeUndefined()
    await expect(generateBundle({ 'entry.js': { type: 'chunk', code: SECRET_SOURCE } })).resolves.toBeUndefined()
    expect(realPath).not.toHaveBeenCalled()
  })

  it('loads device paths when the app has no server-only files', async () => {
    const { load } = setup({ serverOnly: [] })
    await expect(load(`//./${secret}`)).resolves.toBeUndefined()
    await expect(load(`//?/${join(components, 'Missing.js')}?raw`)).resolves.toBeUndefined()
  })

  it('loads other files and virtual modules', async () => {
    const { load } = setup({ serverOnly: [secret] })
    await expect(load(counter)).resolves.toBeUndefined()
    await expect(load('\0virtual:Secret.server.vue')).resolves.toBeUndefined()
  })

  it('compares components registered by a specifier once the bundler resolves them', async () => {
    const { load } = setup({ serverOnly: ['pkg/Secret.server.vue'], resolve: { 'pkg/Secret.server.vue': secret } })
    await expect(load(secret)).rejects.toThrow('is server-only')
    const files = { files: new Set(['pkg/Secret.server.vue']), pages: new Set<string>() }
    const [plugin] = islandsV2ServerOnlyPlugin({ registry: registry([]), serverOnlyFiles: () => files })
    let fail = true
    const ctx = { ...context({}, {}, false), resolve: () => fail ? Promise.reject(new Error('resolve failed')) : Promise.resolve({ id: secret }) }
    await expect(callHook(plugin!, 'load', ctx, secret)).rejects.toThrow('resolve failed')
    fail = false
    await expect(callHook(plugin!, 'load', ctx, secret)).rejects.toThrow('is server-only')
    await expect(callHook(plugin!, 'load', ctx, counter)).resolves.toBeUndefined()
  })

  it('matches a server-only file imported with another case on a case-insensitive file system', async ({ skip }) => {
    const lowerCased = join(components, 'secret.server.vue')
    if (!existsSync(lowerCased)) { skip() }
    const { load } = setup({ serverOnly: [secret] })
    await expect(load(lowerCased)).rejects.toThrow('`components/Secret.server.vue` is server-only')
  })

  it('matches a server-only file imported through another name of it, as the file system resolves it', async ({ skip }) => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const file = join(dir, 'components/Secret.server.vue')
      mkdirSync(join(dir, 'components'))
      mkdirSync(join(dir, 'other'))
      writeFileSync(file, '')
      const aliases: string[] = []
      // Windows gives an 8.3 short name to long names on volumes that keep them.
      for (const alias of [join(dir, 'components/SECRET~1.VUE'), join(dir, 'COMPON~1/secret~1.vue')]) {
        if (existsSync(alias) && realpathSync.native(alias) === realpathSync.native(file)) { aliases.push(alias) }
      }
      // A junction needs no privilege on Windows and is a directory symlink elsewhere.
      symlinkSync(join(dir, 'components'), join(dir, 'junction'), 'junction')
      aliases.push(join(dir, 'junction/Secret.server.vue'))
      try {
        symlinkSync(file, join(dir, 'other/Link.vue'), 'file')
        aliases.push(join(dir, 'other/Link.vue'))
      } catch {
        // Windows refuses file symlinks without developer mode or elevation.
      }
      // A hard link is the same file under an unrelated path, which no path comparison can see.
      linkSync(file, join(dir, 'other/Hard.vue'))
      const { load } = setup({ serverOnly: [file] })
      for (const alias of aliases) {
        await expect(load(alias)).rejects.toThrow('is server-only')
        await expect(load(`${alias}?vue&type=script&setup=true&lang.ts`)).rejects.toThrow('is server-only')
      }
      await expect(load(join(dir, 'other/Hard.vue'))).resolves.toBeUndefined()
      if (aliases.length === 1) { skip('no short name or file symlink on this system') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('compares paths in one Unicode form', async () => {
    const nfd = join(components, 'Café.server.vue')
    const { load } = setup({ serverOnly: [nfd] })
    await expect(load(nfd.normalize('NFC'))).rejects.toThrow('is server-only')
    await expect(load(nfd)).rejects.toThrow('is server-only')
  })

  it('fails a client build that inlines or emits a server-only file as an asset', async () => {
    const { generateBundle } = setup({ serverOnly: [secret] })
    const base64 = Buffer.from(SECRET_SOURCE).toString('base64')
    const chunk = (code: string) => ({ 'entry.js': { type: 'chunk', code } })
    const asset = (source: string | Uint8Array) => ({ 'assets/x.css': { type: 'asset', source } })
    await expect(generateBundle(chunk(`new URL("data:application/octet-stream;base64,${base64}", import.meta.url)`))).rejects.toThrow('`components/Secret.server.vue` is server-only and cannot load on the client; the client build holds its source as an asset')
    await expect(generateBundle(asset(`.a { background: url(data:application/octet-stream;base64,${base64}) }`))).rejects.toThrow('holds its source as an asset')
    await expect(generateBundle(asset(new TextEncoder().encode(SECRET_SOURCE)))).rejects.toThrow('holds its source as an asset')
  })

  it('leaves a client build without server-only assets alone', async () => {
    const { generateBundle } = setup({ serverOnly: [secret, serverPage] })
    const other = Buffer.from(SECRET_SOURCE.replace('TOPSECRET', 'TOPSECREt')).toString('base64')
    await expect(generateBundle({
      'entry.js': { type: 'chunk', code: `new URL("data:image/png;base64,${other}", import.meta.url)` },
      'assets/x.css': { type: 'asset', source: `.a { background: url(data:image/png;base64,${other}) }` },
      'assets/x.png': { type: 'asset', source: new Uint8Array(SECRET_SOURCE.length) },
    })).resolves.toBeUndefined()
  })

  it('only applies to client environments', () => {
    for (const plugin of islandsV2ServerOnlyPlugin({ registry: registry([]), serverOnlyFiles: () => ({ files: new Set(), pages: new Set() }) })) {
      const applies = plugin.applyToEnvironment as (environment: { config: { consumer: string } }) => boolean
      expect(applies({ config: { consumer: 'client' } })).toBe(true)
      expect(applies({ config: { consumer: 'server' } })).toBe(false)
    }
  })
})

describe('IslandsV2Plugins server-only files', () => {
  const component = (pascalName: string, filePath: string, extra: Partial<Component> = {}) => ({ pascalName, filePath, mode: 'all', export: 'default', ...extra }) as Component
  const createNuxt = (pagesEnabled: boolean) => {
    const hooks: Record<string, () => void> = {}
    const pages: NuxtPage[] = [{ path: '/', file: join(root, 'pages/index.vue'), children: [{ path: 'admin', file: serverPage, mode: 'server' }] }]
    const nuxt = {
      options: { experimental: { componentIslands: 'v2' }, dev: false, app: { buildAssetsDir: '/_nuxt/' }, pages: { enabled: pagesEnabled }, _layers: [] },
      apps: {
        default: {
          pages,
          components: [
            component('Secret', secret, { mode: 'server' }),
            component('Extended', islandAll, { island: true }),
            component('OnlyClient', join(components, 'server-placeholder.js'), { mode: 'server', _raw: true }),
            component('Dual', dual, { mode: 'server' }),
            component('Dual', dual, { mode: 'client' }),
          ],
        },
      },
      hook: (name: string, fn: () => void) => { hooks[name] = fn },
    } as unknown as Nuxt
    const plugin = IslandsV2Plugins(nuxt).find(plugin => plugin.name === 'nuxt:islands-v2-server-only')!
    return { pages, hooks, load: (id: string) => callHook(plugin, 'load', context({}, {}, false), id) }
  }
  const { load } = createNuxt(true)

  it('covers server components and nested server pages', async () => {
    await expect(load(secret)).rejects.toThrow('is server-only')
    await expect(load(serverPage)).rejects.toThrow('`pages/admin.server.vue` is server-only')
  })

  it('leaves out islands without server mode, client placeholders and files also registered in a client mode', async () => {
    await expect(load(islandAll)).resolves.toBeUndefined()
    await expect(load(join(components, 'server-placeholder.js'))).resolves.toBeUndefined()
    await expect(load(dual)).resolves.toBeUndefined()
  })

  it('loads the page macro of a server page only when the pages module is on', async () => {
    await expect(load(`${serverPage}?macro=true`)).resolves.toBeUndefined()
    await expect(load(`${secret}?macro=true`)).rejects.toThrow('is server-only')
    await expect(createNuxt(false).load(`${serverPage}?macro=true`)).rejects.toThrow('is server-only')
  })

  it('sees pages changed in place once Nuxt regenerates the app', async () => {
    const nuxt = createNuxt(true)
    await expect(nuxt.load(counter)).resolves.toBeUndefined()
    nuxt.pages.push({ path: '/counter', file: counter, mode: 'server' })
    nuxt.hooks['app:templatesGenerated']!()
    await expect(nuxt.load(counter)).rejects.toThrow('is server-only')
  })
})

function spyRealPath () {
  const native = realpathSync.native
  return vi.spyOn(realpathSync, 'native').mockImplementation(((path: string) => {
    // Windows would look up the host of a path that starts with two separators.
    if (/^[/\\]{2}/.test(path)) { throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' }) }
    return native(path)
  }) as typeof native)
}

function registry (targets: string[]): IslandsV2Registry {
  return { targets: new Map(targets.map(target => [target, target])), components: new Map() }
}

function setup (options: { serverOnly: string[], pages?: string[], targets?: string[], graph?: Graph, resolve?: Record<string, string>, dev?: boolean }) {
  const files = { files: new Set(options.serverOnly), pages: new Set(options.pages) }
  const [plugin, stylePlugin] = islandsV2ServerOnlyPlugin({ registry: registry(options.targets ?? []), serverOnlyFiles: () => files })
  const ctx = context(options.graph ?? {}, options.resolve ?? {}, options.dev ?? false)
  return {
    load: (id: string) => callHook(plugin!, 'load', ctx, id),
    transform: (id: string, code: string) => callHook(plugin!, 'transform', ctx, code, id),
    transformStyle: (id: string, code: string) => callHook(stylePlugin!, 'transform', ctx, code, id),
    generateBundle: (bundle: object) => callHook(plugin!, 'generateBundle', ctx, {}, bundle),
  }
}

function context (graph: Graph, resolved: Record<string, string>, dev: boolean) {
  const importers = (id: string) => Object.keys(graph).filter(importer => graph[importer]!.includes(id))
  return {
    environment: {
      mode: dev ? 'dev' : 'build',
      config: { consumer: 'client', root },
      moduleGraph: { getModuleById: (id: string) => ({ importers: new Set(importers(id).map(importer => ({ id: importer }))) }) },
    },
    resolve: (id: string) => Promise.resolve(resolved[id] ? { id: resolved[id] } : null),
    getModuleIds: () => Object.keys(graph).values(),
    getModuleInfo: (id: string) => ({ importedIds: graph[id] ?? [], dynamicallyImportedIds: [] }),
    parse: (code: string) => parseSync('macro.js', code).program,
    error: (message: string) => { throw new Error(message) },
  }
}

function callHook (plugin: Plugin, hook: 'load' | 'transform' | 'generateBundle', ctx: object, ...args: unknown[]): Promise<unknown> {
  const { handler } = plugin[hook] as { handler: (this: object, ...args: unknown[]) => Promise<unknown> }
  return handler.call(ctx, ...args)
}
