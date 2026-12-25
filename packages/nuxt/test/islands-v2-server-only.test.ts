import { Buffer } from 'node:buffer'
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { clearResolveCache } from 'exsolve'
import { join, normalize, relative } from 'pathe'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Component, Nuxt, NuxtPage } from '@nuxt/schema'
import { parseSync } from 'rolldown/utils'
import type { Plugin } from 'vite'
import { IslandsV2Plugins } from '../src/islands-v2/plugins'
import type { IslandsV2Registry } from '../src/islands-v2/plugins/manifest'
import { canonicalPath, createCanonicalPathCache } from '../src/islands-v2/plugins/scan'
import { islandsV2ServerOnlyPlugin } from '../src/islands-v2/plugins/server-only'

type Graph = Record<string, string[]>
type SetupOptions = { serverOnly: string[], pages?: string[], targets?: string[], graph?: Graph, resolve?: Record<string, string>, dev?: boolean }

const SECRET_SOURCE = '<script setup>const token = "TOPSECRET"</script>'
const REFUSED = 'is server-only'
const WRAPPER = 'nuxt_component=server&nuxt_component_name=Secret&nuxt_component_export=default'

const root = join(fileURLToPath(new URL('./.tmp/islands-v2-server-only', import.meta.url)))
const components = join(root, 'components')
const secret = join(components, 'Secret.server.vue')
const logic = join(components, 'Logic.server.js')
const barrel = join(components, 'index.ts')
const wrapper = join(components, 'Wrapper.vue')
const counter = join(components, 'Counter.vue')
const serverPage = join(root, 'pages/admin.server.vue')
const islandAll = join(components, 'Extended.vue')
const dual = join(components, 'Dual.vue')
// The usual app: a server component, a server-only module and a server page.
const APP: SetupOptions = { serverOnly: [secret, logic, serverPage], pages: [serverPage] }

beforeAll(() => {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(join(root, 'pages'), { recursive: true })
  mkdirSync(components, { recursive: true })
  for (const file of [barrel, wrapper, counter, serverPage, islandAll, dual]) { writeFileSync(file, '') }
  writeFileSync(secret, SECRET_SOURCE)
  writeFileSync(logic, 'export const token = "TOPSECRET"')
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('islandsV2ServerOnlyPlugin', () => {
  it.each<[string, SetupOptions, string, string[]]>([
    ['in a client build reached from a target', { serverOnly: [secret], targets: [wrapper], graph: { [barrel]: [secret], [wrapper]: [barrel] } }, `\`components/Secret.server.vue\` is server-only and cannot load on the client; it is imported by \`components/index.ts\`, reached from the v-load-client target \`components/Wrapper.vue\`.`, ['?vue&type=script&setup=true&lang.ts', '?raw']],
    ['in dev through the module graph', { serverOnly: [secret], targets: [barrel], graph: { [barrel]: [secret] }, dev: true }, 'it is imported by the v-load-client target `components/index.ts`.', []],
    ['outside v-load-client targets', { serverOnly: [secret], graph: { [counter]: [secret] } }, 'cannot load on the client; it is imported by `components/Counter.vue`.', []],
    ['without anything pulling it in', { serverOnly: [secret] }, '`components/Secret.server.vue` is server-only and cannot load on the client. Server components and server pages only render on the server', []],
  ])('refuses a server-only file %s, naming what pulls it in', async (_, options, message, subRequests) => {
    const { load } = setup(options)
    await expect(load(secret)).rejects.toThrow(message)
    for (const query of subRequests) { await expect(load(`${secret}${query}`)).rejects.toThrow(REFUSED) }
  })

  it.each([
    ['the server component wrapper', `${secret}?${WRAPPER}`],
    ['the async server component wrapper', `${secret}?${WRAPPER.replace('=server', '=server,async')}`],
    ['the page macro of a server page', `${serverPage}?macro=true`],
    ['a style block', `${secret}?vue&type=style&index=0&lang.css`],
    ['a scoped style block', `${secret}?vue&type=style&index=1&scoped=7ba5bd90&lang.scss`],
    ['a direct style block', `${secret}?direct&vue&type=style&index=0&lang.css`],
    ['a CSS module style block', `${secret}?vue&type=style&index=0&module=true&lang.module.css`],
    ['a named scoped CSS module style block', `${secret}?vue&type=style&index=0&scoped=7ba5bd90&module=classes&lang.module.scss`],
    ['a style block with a dev HMR timestamp and used flag', `${secret}?vue&type=style&index=0&scoped=7ba5bd90&lang.css&used&t=1700000000000`],
    ['a page meta block with the other attributes plugin-vue adds', `${serverPage}?macro=true&vue&type=script&setup=true&vapor&lang.ts`],
    ['a page meta block with generic script setup', `${serverPage}?macro=true&vue&type=script&setup=true&generic=T%20extends%20string&lang.ts`],
    // As plugin-vue encodes it, and as the dev server decodes it.
    ['a style block with an encoded media attribute', `${secret}?vue&type=style&index=1&media=print%20and%20(min-width%3A%201px)&lang.css`],
    ['another file', counter],
    ['a virtual module', '\0virtual:Secret.server.vue'],
    // Windows drops trailing dots, but `Counter.vue` is not server-only.
    ['another file behind a trailing dot', `${counter}.`],
    ['another file behind a trailing dot with a raw query', `${counter}.?raw`],
    ['a UNC path', '//server/share/x.js'],
    ['a protocol-relative URL', '//cdn.example.com/x.js'],
    ['a near miss of a device prefix', '//?x/y.js'],
  ])('loads %s, which carries none of the server-only code', async (_, id) => {
    spyRealPath()
    await expect(setup(APP).load(id)).resolves.toBeUndefined()
  })

  it.each([
    // No plugin strips the page macro of a component down.
    ['the page macro of a server component', `${secret}?macro=true`, '`components/Secret.server.vue` is server-only'],
    ['a page meta block of a server component', `${secret}?macro=true&vue&type=script&setup=true&lang.ts`, REFUSED],
    // Vite reads the file without the hash.
    ['a file behind a hash with a raw query', `${secret}#x?raw`, '`components/Secret.server.vue` is server-only'],
    ['a file behind a hash', `${secret}#x`, REFUSED],
    ['a module behind a hash', `${logic}#x`, '`components/Logic.server.js` is server-only'],
    // Vite still reads it when no plugin takes the query.
    // Nuxt ignores `**/-*.*`, so the wrapper plugin skips this id.
    ['a wrapper query behind a hash', `${logic}#/-a.b?nuxt_component=server&nuxt_component_name=X&nuxt_component_export=default`, '`components/Logic.server.js` is server-only'],
    ['a page macro behind a hash', `${serverPage}#x?macro=true`, '`pages/admin.server.vue` is server-only'],
    ...['//./', '//?/', '\\??\\', '/\\./'].flatMap(prefix => ['', '?raw'].map(query => [
      `a device path starting with ${prefix}${query && ' and a raw query'}`,
      `${prefix}${prefix === '\\??\\' ? counter.replaceAll('/', '\\') : counter}${query}`,
      'starts with a Windows device prefix',
    ] as [string, string, string])),
  ])('refuses %s', async (_, id, message) => {
    await expect(setup(APP).load(id)).rejects.toThrow(message)
  })

  it.each([
    ['a bare `macro` key', '?macro'],
    ['`macro` with a raw query', '?macro=true&raw'],
    ['a macro template block, which the page meta plugin skips', '?macro=true&vue&type=template&lang.js'],
    ['a wrapper without its name and export', '?nuxt_component=server'],
    ['a client wrapper, which imports the file itself', '?nuxt_component=client&nuxt_component_name=Secret&nuxt_component_export=default'],
    ['an unknown wrapper mode', '?nuxt_component=other&nuxt_component_name=Secret&nuxt_component_export=default'],
    ['a wrapper with a raw query', `?${WRAPPER}&raw`],
    ['a raw style block', '?vue&type=style&raw'],
    ['a style block with a url query', '?vue&type=style&index=0&lang.css&url'],
    ['a duplicated `type` key', '?vue&type=style&index=0&lang.css&type=template'],
    ['a style block with a second query', '?vue&type=style&index=0&lang.css?raw'],
    ['an encoded raw query', '?vue&type=style&index=0&lang.css&r%61w'],
    ['an encoded attribute key', '?vue&type=style&index=0&d%61ta&lang.css'],
    ['a style block with a non-numeric timestamp', '?vue&type=style&index=0&lang.css&t=raw'],
    ['a page meta block smuggling raw in generic', '?macro=true&vue&type=script&setup=true&generic=%26raw&lang.ts'],
    ['a script block outside page meta', '?vue&type=script&setup=true&lang.ts'],
  ])('refuses %s on a server component and a server page', async (_, query) => {
    const { load } = setup(APP)
    await expect(load(`${secret}${query}`)).rejects.toThrow(REFUSED)
    await expect(load(`${serverPage}${query}`)).rejects.toThrow(REFUSED)
  })

  it.each(['raw', 'url', 'worker', 'src', 'type', 'nuxt_component'])('refuses `%s` as a block attribute, however it is spelled', async (key) => {
    const { load } = setup(APP)
    for (const attribute of [key, `${key}=1`, `data-x=%26${key}`]) {
      // After another attribute, as `scoped=<id>` right after the index is the scope plugin-vue adds.
      await expect(load(`${secret}?vue&type=style&index=0&data-y&${attribute}&lang.css`)).rejects.toThrow(REFUSED)
      await expect(load(`${serverPage}?macro=true&vue&type=script&setup=true&${attribute}&lang.ts`)).rejects.toThrow(REFUSED)
    }
  })

  it('loads the page meta module of a server page without its map, which may carry the page', async () => {
    const { transform } = setup(APP)
    for (const code of [
      'const __nuxt_page_meta = { layout: "x" }\nexport default __nuxt_page_meta',
      'let __nuxt_page_meta\ntry {\n__nuxt_page_meta = {}\n} catch (error) {}\nexport default __nuxt_page_meta\nif (import.meta.hot) {}',
      `export { default } from "${serverPage}?macro=true&vue&type=script&setup=true&lang.ts"`,
    ]) {
      expect(await transform(`${serverPage}?macro=true`, code)).toEqual({ code, map: { mappings: '' } })
    }
    expect(await transform(`${counter}?macro=true`, 'export default {}')).toBeUndefined()
    expect(await transform(`${serverPage}?macro=true&raw`, 'export default {}')).toBeUndefined()
  })

  it.each([
    ['the page itself', `${serverPage}?macro=true`, '// __nuxt_page_meta\nconst SECRET = 1\nconst _sfc_main = { setup: () => SECRET }\nexport default _sfc_main'],
    ['the page itself, in its script block', `${serverPage}?macro=true&vue&type=script&setup=true&lang.ts`, '// __nuxt_page_meta\nconst SECRET = 1\nconst _sfc_main = { setup: () => SECRET }\nexport default _sfc_main'],
    ['a re-export of more than the default', `${serverPage}?macro=true`, `export { default, SECRET } from "./other.js"`],
    // The page meta plugin leaves the re-export of a whole module as it is.
    ['a re-export of another component', `${serverPage}?macro=true`, `export { default } from "../views/Impl.vue"`],
    ['extra server declarations alongside __nuxt_page_meta', `${serverPage}?macro=true`, `const SECRET = "db"; const __nuxt_page_meta = {}; export default __nuxt_page_meta`],
  ])('refuses a page macro module the page meta plugin left as %s', async (_, id, code) => {
    await expect(setup(APP).transform(id, code)).rejects.toThrow('`pages/admin.server.vue` is server-only and cannot load on the client; its page meta module still holds the page itself')
  })

  it('refuses a style block query on a non-vue server-only file', async () => {
    const { load } = setup(APP)
    await expect(load(`${logic}?vue&type=style&index=0&lang.css`)).rejects.toThrow(REFUSED)
  })

  it('drops the map of server-only style blocks, which carries the whole file', async () => {
    const { transformStyle } = setup(APP)
    expect(await transformStyle(`${secret}?vue&type=style&index=0&scoped=7ba5bd90&lang.css`, '.a {}')).toEqual({ code: '.a {}', map: { mappings: '' } })
    expect(await transformStyle(`${secret}?direct&vue&type=style&index=0&lang.module.css`, '.a {}')).toEqual({ code: '.a {}', map: { mappings: '' } })
    expect(await transformStyle(`${counter}?vue&type=style&index=0&lang.css`, '.a {}')).toBeUndefined()
  })

  it('goes by the full name of a path holding a hash', async () => {
    const hashedRoot = join(root, 'dir#1')
    const component = join(hashedRoot, 'components/Secret.server.vue')
    const page = join(hashedRoot, 'pages/admin.server.vue')
    const hashed = join(components, 'Hashed#1.server.vue')
    const plain = join(components, 'Plain#1.vue')
    mkdirSync(join(hashedRoot, 'components'), { recursive: true })
    mkdirSync(join(hashedRoot, 'pages'), { recursive: true })
    for (const file of [component, page, hashed, plain]) { writeFileSync(file, file === component ? SECRET_SOURCE : '') }
    const { load } = setup({ serverOnly: [component, page, secret, hashed], pages: [page] })
    for (const id of [`${component}?${WRAPPER}`, `${component}?vue&type=style&index=0&lang.css`, `${page}?macro=true`, `${hashed}?${WRAPPER.replace('Secret', 'Hashed')}`, plain, `${plain}?raw`]) {
      await expect(load(id), id).resolves.toBeUndefined()
    }
    await expect(load(component)).rejects.toThrow('`dir#1/components/Secret.server.vue` is server-only')
    await expect(load(hashed)).rejects.toThrow('`components/Hashed#1.server.vue` is server-only')
    await expect(load(`${component}?raw`)).rejects.toThrow(REFUSED)
    await expect(load(`${hashed}?raw`)).rejects.toThrow(REFUSED)
  })

  it('refuses a server-only file behind a drive-relative id, which Node reads from the current directory of its drive', async ({ skip }) => {
    if (process.platform !== 'win32') { skip() }
    const cwd = process.cwd()
    const drive = secret.slice(0, 2)
    const { load } = setup({ serverOnly: [secret] })
    const expectRefused = async (id: string) => {
      await expect(load(id)).rejects.toThrow('`components/Secret.server.vue` is server-only')
      await expect(load(`${id}?raw`)).rejects.toThrow(REFUSED)
    }
    if (cwd.slice(0, 2).toLowerCase() === drive.toLowerCase()) { await expectRefused(`${drive}${relative(cwd, secret)}`) }
    // As Vite resolves `/@id/C:/path/to/file`, relative to the root of the drive here.
    process.chdir(`${drive}/`)
    try {
      await expectRefused(`${drive}${secret.slice(3)}`)
    } finally {
      process.chdir(cwd)
    }
  })

  it('refuses a server-only file behind names with trailing dots or spaces, which Windows drops', async ({ skip }) => {
    const { load } = setup(APP)
    if (process.platform !== 'win32') {
      await expect(load(`${secret}.`)).resolves.toBeUndefined()
      await expect(load(`${secret} `)).resolves.toBeUndefined()
      skip()
    }
    for (const id of [`${secret}.`, `${secret} `, join(`${components}.`, 'Secret.server.vue')]) {
      await expect(load(id), id).rejects.toThrow(REFUSED)
      await expect(load(`${id}?raw`), id).rejects.toThrow(REFUSED)
    }
  })

  it('names a refused device path without its query or control characters, and keeps the message short', async () => {
    const { load } = setup({ serverOnly: [secret] })
    await expect(load(`//?/${counter}?raw#x`)).rejects.toThrow(`\`//?/${counter}\` starts with a Windows device prefix (\`//./\`, \`//?/\` or \`\\??\\\`), which Nuxt does not load on the client while the app has server components or server pages.`)
    await expect(load(`//./${counter}#x?raw`)).rejects.toThrow(`\`//./${counter}\` starts with a Windows device prefix`)
    await expect(load(`\\??\\${counter}?raw`)).rejects.toThrow(`\`\\??\\${counter}\` starts with a Windows device prefix`)
    await expect(load('//./a\nb\rc\u001B[31md\0.js')).rejects.toThrow('`//./abc[31md.js` starts with a Windows device prefix')
    const error: Error = await load(`//./${'a'.repeat(8192)}`).catch((error: Error) => error) as Error
    expect(error.message.length).toBeLessThan(400)
    expect(error.message).toContain(`${'a'.repeat(10)}...\``)
  })

  it('does no file system work and loads device paths when the app has no server-only files', async () => {
    const realPath = spyRealPath()
    const { load, transform, transformStyle, generateBundle } = setup({ serverOnly: [] })
    for (const id of [join(components, 'File0.vue'), join(components, 'File1.vue'), `${counter}?raw`, `${counter}#x?raw`]) {
      await expect(load(id)).resolves.toBeUndefined()
    }
    expect(await transform(`${counter}?macro=true`, 'export default {}')).toBeUndefined()
    expect(await transformStyle(`${counter}?vue&type=style&index=0&lang.css`, '.a {}')).toBeUndefined()
    await expect(generateBundle({ 'entry.js': { type: 'chunk', code: SECRET_SOURCE } })).resolves.toBeUndefined()
    expect(realPath).not.toHaveBeenCalled()

    realPath.mockRestore()
    await expect(load(`//./${secret}`)).resolves.toBeUndefined()
    await expect(load(`//?/${join(components, 'Missing.js')}?raw`)).resolves.toBeUndefined()
  })

  it('compares components registered by a specifier once the bundler resolves them', async () => {
    await expect(setup({ serverOnly: ['pkg/Secret.server.vue'], resolve: { 'pkg/Secret.server.vue': secret } }).load(secret)).rejects.toThrow(REFUSED)
  })

  it('matches a server-only file imported with another case on a case-insensitive file system', async ({ skip }) => {
    const lowerCased = join(components, 'secret.server.vue')
    if (!existsSync(lowerCased)) { skip() }
    await expect(setup({ serverOnly: [secret] }).load(lowerCased)).rejects.toThrow('`components/Secret.server.vue` is server-only')
  })

  it('matches a server-only file imported with another case when `realpath` keeps the input case', async () => {
    spyRealPathKeepingInputCase()
    for (const id of [
      join(components, 'secret.server.vue'),
      join(root, 'COMPONENTS', 'secret.server.vue'),
      `${join(root, 'COMPONENTS', 'secret.server.vue')}?raw`,
    ]) {
      await expect(setup({ serverOnly: [secret] }).load(id), id).rejects.toThrow('`components/Secret.server.vue` is server-only')
    }
  })

  it.each([
    ['different normalization and case', 'Café.server.vue'.normalize('NFD'), 'café.server.vue'.normalize('NFC')],
    ['final sigma case alias', '\u03A3.server.vue', '\u03C2.server.vue'],
    ['sharp s case alias', '\u00DF.server.vue', 'SS.server.vue'],
    ['capital sharp s case alias', '\u1E9E.server.vue', '\u00DF.server.vue'],
  ])('matches a server-only file imported through a %s when `realpath` keeps the input case', async (_, storedName, aliasName) => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const file = join(dir, storedName)
      writeFileSync(file, SECRET_SOURCE)
      spyRealPathKeepingInputCase()
      await expect(setup({ serverOnly: [file] }).load(join(dir, aliasName))).rejects.toThrow(REFUSED)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reuses ancestor case checks across files and clears them on watchChange', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const sub = join(dir, 'components')
      mkdirSync(sub)
      const fileA = join(sub, 'Secret.server.vue')
      const fileB = join(sub, 'OtherA.vue')
      const fileC = join(sub, 'OtherB.vue')
      for (const file of [fileA, fileB, fileC]) { writeFileSync(file, SECRET_SOURCE) }
      const spy = spyRealPathKeepingInputCase()
      const { load, watchChange } = setup({ serverOnly: [fileA] })
      await expect(load(fileB)).resolves.toBeUndefined()
      const callsAfterFirst = spy.mock.calls.length
      await expect(load(fileC)).resolves.toBeUndefined()
      expect(spy.mock.calls.length - callsAfterFirst).toBe(1)
      await expect(load(join(sub, 'secret.server.vue'))).rejects.toThrow(REFUSED)

      renameSync(fileC, join(sub, 'otherb.vue'))
      watchChange()
      const callsAfterWatch = spy.mock.calls.length
      await expect(load(fileB)).resolves.toBeUndefined()
      expect(spy.mock.calls.length - callsAfterWatch).toBeGreaterThan(1)
      await expect(load(join(sub, 'SECRET.server.vue'))).rejects.toThrow(REFUSED)

      const renamedSecret = join(sub, 'secret.server.vue')
      renameSync(fileA, renamedSecret)
      watchChange()
      await expect(load(renamedSecret)).rejects.toThrow(REFUSED)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('recomputes canonical server-only files if watchChange fires while a load is awaiting resolution', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const sub = join(dir, 'components')
      mkdirSync(sub)
      const original = join(sub, 'Secret.server.vue')
      const renamed = join(sub, 'secret.server.vue')
      writeFileSync(original, SECRET_SOURCE)
      spyRealPathKeepingInputCase()

      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      let blocked = true
      const files = { files: new Set([original]), pages: new Set<string>(), clientFiles: new Set(['pkg/Client.vue']) }
      const [plugin] = islandsV2ServerOnlyPlugin({ registry: registry([]), serverOnlyFiles: () => files })
      const ctx = {
        ...context({}, {}, true),
        resolve: async (id: string) => {
          if (id === 'pkg/Client.vue' && blocked) {
            await gate
          }
          return null
        },
      }
      const loadPromise = callHook(plugin!, 'load', ctx, renamed)
      await new Promise(resolve => setTimeout(resolve, 0))
      renameSync(original, renamed)
      ;(plugin!.watchChange as (this: object, id: string, change: { event: 'update' }) => void).call(ctx, renamed, { event: 'update' })
      blocked = false
      release()
      await expect(loadPromise).rejects.toThrow(REFUSED)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refreshes cached directory entries for files created after caching', () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const first = join(dir, 'First.vue')
      writeFileSync(first, '')
      spyRealPathKeepingInputCase()
      const cache = createCanonicalPathCache()
      expect(canonicalPath(join(dir, 'first.vue'), cache)).toBe(normalize(first))

      const second = join(dir, 'Second.vue')
      writeFileSync(second, '')
      expect(canonicalPath(join(dir, 'second.vue'), cache)).toBe(normalize(second))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps dotless `ı` distinct from `i` when matching server-only files by case', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const serverFile = join(dir, 'i.server.vue')
      const dotlessFile = join(dir, '\u0131.server.vue')
      writeFileSync(serverFile, SECRET_SOURCE)
      writeFileSync(dotlessFile, '')
      spyRealPathKeepingInputCase()
      const { load } = setup({ serverOnly: [serverFile] })
      await expect(load(join(dir, 'I.server.vue'))).rejects.toThrow(REFUSED)
      await expect(load(dotlessFile)).resolves.toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('probes ASCII case before non-ASCII letters when checking directory case sensitivity', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const file = join(dir, '\u03A3.server.vue')
      writeFileSync(file, SECRET_SOURCE)
      vi.spyOn(realpathSync, 'native').mockImplementation(((path: string) => {
        if (path.startsWith(join(dir, '\u03C3.'))) {
          throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
        }
        return path
      }) as typeof realpathSync.native)
      await expect(setup({ serverOnly: [file] }).load(join(dir, '\u03A3.SERVER.vue'))).rejects.toThrow(REFUSED)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a newly generated case-distinct file distinct with a populated cache', ({ skip }) => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const upper = join(dir, 'A.vue')
      const lower = join(dir, 'a.vue')
      writeFileSync(upper, '')
      if (existsSync(lower)) { skip() }
      writeFileSync(lower, '')
      const secretFile = join(dir, 'Secret.server.vue')
      const generated = join(dir, 'secret.server.vue')
      writeFileSync(secretFile, SECRET_SOURCE)
      const cache = createCanonicalPathCache()
      canonicalPath(upper, cache)
      writeFileSync(generated, '')
      expect(canonicalPath(generated, cache)).toBe(normalize(generated))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('matches a server-only file imported through another name of it, as the file system resolves it', async ({ skip }) => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const file = join(dir, 'components/Secret.server.vue')
      mkdirSync(join(dir, 'components'))
      mkdirSync(join(dir, 'other'))
      writeFileSync(file, '')
      // Windows gives an 8.3 short name to long names on volumes that keep them.
      const aliases = [join(dir, 'components/SECRET~1.VUE'), join(dir, 'COMPON~1/secret~1.vue')]
        .filter(alias => existsSync(alias) && realpathSync.native(alias) === realpathSync.native(file))
      // A junction needs no privilege on Windows and is a directory symlink elsewhere.
      symlinkSync(join(dir, 'components'), join(dir, 'junction'), 'junction')
      aliases.push(join(dir, 'junction/Secret.server.vue'))
      try {
        symlinkSync(file, join(dir, 'other/Link.vue'), 'file')
        aliases.push(join(dir, 'other/Link.vue'))
      } catch {
        // Windows refuses file symlinks without developer mode or elevation.
      }
      // A hard link is the same file under an unrelated path. No path comparison can see it.
      linkSync(file, join(dir, 'other/Hard.vue'))
      const { load } = setup({ serverOnly: [file] })
      for (const alias of aliases) {
        await expect(load(alias)).rejects.toThrow(REFUSED)
        await expect(load(`${alias}?vue&type=script&setup=true&lang.ts`)).rejects.toThrow(REFUSED)
      }
      await expect(load(join(dir, 'other/Hard.vue'))).resolves.toBeUndefined()
      if (aliases.length === 1) { skip('no short name or file symlink on this system') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('compares paths in one Unicode form', async () => {
    const nfd = join(components, 'Café.server.vue'.normalize('NFD'))
    const nfc = nfd.normalize('NFC')
    expect(nfc).not.toBe(nfd)
    const { load } = setup({ serverOnly: [nfd] })
    await expect(load(nfc)).rejects.toThrow(REFUSED)
    await expect(load(nfd)).rejects.toThrow(REFUSED)
  })

  it('fails a client build that inlines or emits a server-only file as an asset, and only then', async () => {
    const { generateBundle } = setup(APP)
    const base64 = Buffer.from(SECRET_SOURCE).toString('base64')
    const asset = (source: string | Uint8Array) => ({ 'assets/x.css': { type: 'asset', source } })
    await expect(generateBundle({ 'entry.js': { type: 'chunk', code: `new URL("data:application/octet-stream;base64,${base64}", import.meta.url)` } })).rejects.toThrow('`components/Secret.server.vue` is server-only and cannot load on the client; the client build holds its source as an asset')
    await expect(generateBundle({ 'entry.js': { type: 'chunk', code: `new URL("data:text/plain,${encodeURIComponent(SECRET_SOURCE)}", import.meta.url)` } })).rejects.toThrow('holds its source as an asset')
    await expect(generateBundle(asset(`.a { background: url(data:application/octet-stream;base64,${base64}) }`))).rejects.toThrow('holds its source as an asset')
    await expect(generateBundle(asset(new TextEncoder().encode(SECRET_SOURCE)))).rejects.toThrow('holds its source as an asset')

    const other = Buffer.from(SECRET_SOURCE.replace('TOPSECRET', 'TOPSECREt')).toString('base64')
    await expect(generateBundle({
      'entry.js': { type: 'chunk', code: `new URL("data:image/png;base64,${other}", import.meta.url)` },
      'assets/x.css': { type: 'asset', source: `.a { background: url(data:image/png;base64,${other}) }` },
      'assets/x.png': { type: 'asset', source: new Uint8Array(SECRET_SOURCE.length) },
    })).resolves.toBeUndefined()
  })

  it('only guards client environments', () => {
    const plugins = islandsV2ServerOnlyPlugin({ registry: registry([]), serverOnlyFiles: () => ({ files: new Set(), pages: new Set() }) })
    const appliedTo = (consumer: string) => plugins
      .filter(plugin => (plugin.applyToEnvironment as (environment: { config: { consumer: string } }) => boolean)({ config: { consumer } }))
      .map(plugin => plugin.name)
    expect(appliedTo('client')).toEqual(['nuxt:islands-v2-server-only', 'nuxt:islands-v2-server-only-style-maps'])
    expect(appliedTo('server')).toEqual(['nuxt:islands-v2-server-only-resolve'])
  })
})

describe('IslandsV2Plugins server-only files', () => {
  const component = (pascalName: string, filePath: string, extra: Partial<Component> = {}) => ({ pascalName, filePath, mode: 'all', export: 'default', ...extra }) as Component
  const createNuxt = (pagesEnabled: boolean, registered: Component[] = []) => {
    const hooks: Record<string, () => void> = {}
    const pages: NuxtPage[] = [{ path: '/', file: join(root, 'pages/index.vue'), children: [{ path: 'admin', file: serverPage, mode: 'server' }] }]
    const nuxt = {
      options: { experimental: { componentIslands: true }, dev: false, app: { buildAssetsDir: '/_nuxt/' }, pages: { enabled: pagesEnabled }, _layers: [], rootDir: root, modulesDir: [join(root, 'node_modules')], alias: { '~': root, '#split': 'split-pkg' } },
      apps: {
        default: {
          pages,
          components: [
            component('Secret', secret, { mode: 'server' }),
            component('Extended', islandAll, { island: true }),
            component('OnlyClient', join(components, 'server-placeholder.js'), { mode: 'server', _raw: true }),
            component('Dual', dual, { mode: 'server' }),
            component('Dual', dual, { mode: 'client' }),
            ...registered,
          ],
        },
      },
      hook: (name: string, fn: () => void) => { hooks[name] = fn },
    } as unknown as Nuxt
    const plugin = IslandsV2Plugins(nuxt).find(plugin => plugin.name === 'nuxt:islands-v2-server-only')!
    return { pages, hooks, load: (id: string) => callHook(plugin, 'load', context({}, {}, false), id) }
  }

  it('covers server components and nested server pages, and the page macro of a server page only when the pages module is on', async () => {
    const { load } = createNuxt(true)
    await expect(load(secret)).rejects.toThrow(REFUSED)
    await expect(load(serverPage)).rejects.toThrow('`pages/admin.server.vue` is server-only')
    await expect(load(`${secret}?macro=true`)).rejects.toThrow(REFUSED)
    await expect(load(`${serverPage}?macro=true`)).resolves.toBeUndefined()
    await expect(createNuxt(false).load(`${serverPage}?macro=true`)).rejects.toThrow(REFUSED)
  })

  it('leaves out islands without server mode, client placeholders and files also registered in a client mode', async () => {
    const { load } = createNuxt(true)
    for (const id of [islandAll, join(components, 'server-placeholder.js'), dual]) { await expect(load(id)).resolves.toBeUndefined() }
  })

  it('leaves out a server-only file also registered for the client under another case', async () => {
    spyRealPathKeepingInputCase()
    const lowerSecret = join(components, 'secret.server.vue')
    const { load } = createNuxt(true, [component('SecretClient', lowerSecret, { mode: 'client' })])
    await expect(load(secret)).resolves.toBeUndefined()
    await expect(load(lowerSecret)).resolves.toBeUndefined()
  })

  it('keeps a distinct NFD server-only file guarded when an NFC client file shares its normalized path', async ({ skip }) => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nuxt-server-only-')))
    try {
      const nfd = join(dir, 'Café.server.vue'.normalize('NFD'))
      const nfc = join(dir, 'Café.server.vue'.normalize('NFC'))
      writeFileSync(nfd, SECRET_SOURCE)
      if (existsSync(nfc)) { skip() }
      writeFileSync(nfc, '')
      const { load } = createNuxt(true, [
        component('CafeServer', nfd, { mode: 'server' }),
        component('CafeClient', nfc, { mode: 'client' }),
      ])
      await expect(load(nfd)).rejects.toThrow(REFUSED)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('components registered by a package export', () => {
    const pkg = join(root, 'node_modules/split-pkg')

    beforeAll(() => {
      mkdirSync(join(pkg, 'dist'), { recursive: true })
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({
        name: 'split-pkg',
        exports: {
          '.': { node: './Node.vue', default: './Browser.vue' },
          './secret': { browser: './Browser.vue', default: './Node.vue' },
          './edge': { workerd: './Edge.vue', default: { require: './Require.vue', import: './Browser.vue' } },
          './server': { node: './Node.vue' },
          './nested': { browser: './Browser.vue', default: './dist/Nested.vue' },
          './public': './Shared.vue',
          './shared': { browser: './Browser.vue', default: './Shared.vue' },
          './parts/deep/*': './deep/*.vue',
          './parts/*': { browser: './parts/*.browser.vue', default: './parts/*.node.vue' },
          './*': { browser: './Browser.vue', default: './*' },
          './*.ce': { browser: './browser/*.vue', default: './server/*.vue' },
          './named': { browser: './named/Browser.vue', default: './named/Node.vue' },
        },
      }))
      writeFileSync(join(root, 'package.json'), JSON.stringify({
        name: 'app',
        exports: { './self': { browser: './self/Browser.vue', default: './self/Node.vue' } },
        imports: { '#forwarded': 'split-pkg/secret', '#loop': '#loop', '#own/*': { browser: './own/*.browser.vue', node: 'split-pkg/server', default: './own/*.vue' } },
      }))
      writeFileSync(join(pkg, 'dist/package.json'), '{"type":"module"}')
      for (const dir of ['parts', 'deep', 'browser', 'server', 'named']) { mkdirSync(join(pkg, dir), { recursive: true }) }
      for (const file of ['Node', 'Browser', 'Edge', 'Require', 'Other', 'Shared', 'dist/Nested', 'deep/a', 'browser/a', 'server/a', 'named/Browser', 'named/Node', 'parts/a.browser', 'parts/a.node', 'parts/b.node']) {
        writeFileSync(join(pkg, `${file}.vue`), SECRET_SOURCE)
      }
      writeFileSync(join(pkg, 'named/package.json'), '{"name":"named"}')
      clearResolveCache()
    })

    it.each([
      ['split-pkg', ['Node.vue', 'Browser.vue']],
      ['split-pkg/secret', ['Node.vue', 'Browser.vue']],
      ['#split/secret', ['Node.vue', 'Browser.vue']],
      ['split-pkg/edge', ['Edge.vue', 'Require.vue', 'Browser.vue']],
      ['split-pkg/server', ['Node.vue']],
      ['split-pkg/nested', ['dist/Nested.vue', 'Browser.vue']],
      ['split-pkg/parts/a', ['parts/a.node.vue', 'parts/a.browser.vue']],
      ['split-pkg/parts/deep/a', ['deep/a.vue']],
      ['split-pkg/parts/c%20d', ['parts/c d.node.vue', 'parts/c d.browser.vue', 'parts/c%20d.node.vue', 'parts/c%20d.browser.vue']],
      ['split-pkg/parts/100%', ['parts/100%.node.vue', 'parts/100%.browser.vue']],
      ['~/node_modules/split-pkg/Node.vue', ['Node.vue']],
      ['split-pkg/a.ce', ['server/a.vue', 'browser/a.vue']],
      ['split-pkg/named', ['named/Node.vue', 'named/Browser.vue']],
      ['#forwarded', ['Node.vue', 'Browser.vue']],
      ['#own/a', ['Node.vue', '../../own/a.vue', '../../own/a.browser.vue']],
      ['app/self', ['../../self/Node.vue', '../../self/Browser.vue']],
      ['#loop', []],
    ])('refuses every file that `%s` can resolve to', async (filePath, files) => {
      const { load } = createNuxt(true, [component('Split', filePath, { mode: 'server' })])
      for (const file of files) { await expect(load(join(pkg, file)), file).rejects.toThrow(REFUSED) }
      // `Shared.vue` belongs to an export with the same browser target, and `a.ce` to a less specific pattern.
      for (const file of ['Shared.vue', 'Other.vue', 'parts/b.node.vue', 'a.ce']) { await expect(load(join(pkg, file)), file).resolves.toBeUndefined() }
    })

    it('leaves out a target also registered for the client', async () => {
      const { load } = createNuxt(true, [
        component('Split', 'split-pkg/secret', { mode: 'server' }),
        component('Shared', join(pkg, 'Browser.vue')),
      ])
      await expect(load(join(pkg, 'Node.vue'))).rejects.toThrow(REFUSED)
      await expect(load(join(pkg, 'Browser.vue'))).resolves.toBeUndefined()
    })
  })

  it('sees pages changed in place once Nuxt regenerates the app', async () => {
    const nuxt = createNuxt(true)
    await expect(nuxt.load(counter)).resolves.toBeUndefined()
    nuxt.pages.push({ path: '/counter', file: counter, mode: 'server' })
    nuxt.hooks['app:templatesGenerated']!()
    await expect(nuxt.load(counter)).rejects.toThrow(REFUSED)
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

function spyRealPathKeepingInputCase () {
  return vi.spyOn(realpathSync, 'native').mockImplementation(((path: string) => path) as typeof realpathSync.native)
}

function registry (targets: string[]): IslandsV2Registry {
  return { targets: new Map(targets.map(target => [target, target])), components: new Map() }
}

function setup (options: SetupOptions) {
  const files = { files: new Set(options.serverOnly), pages: new Set(options.pages) }
  const [plugin, stylePlugin] = islandsV2ServerOnlyPlugin({ registry: registry(options.targets ?? []), serverOnlyFiles: () => files })
  const ctx = context(options.graph ?? {}, options.resolve ?? {}, options.dev ?? false)
  return {
    load: (id: string) => callHook(plugin!, 'load', ctx, id),
    transform: (id: string, code: string) => callHook(plugin!, 'transform', ctx, code, id),
    transformStyle: (id: string, code: string) => callHook(stylePlugin!, 'transform', ctx, code, id),
    generateBundle: (bundle: object) => callHook(plugin!, 'generateBundle', ctx, {}, bundle),
    watchChange: () => (plugin!.watchChange as (this: object, id: string, change: { event: 'update' }) => void).call(ctx, '', { event: 'update' }),
  }
}

function context (graph: Graph, resolved: Record<string, string>, dev: boolean) {
  const importers = (id: string) => Object.keys(graph).filter(importer => graph[importer]!.includes(id))
  return {
    environment: {
      mode: dev ? 'dev' : 'build',
      config: { consumer: 'client', root, resolve: { alias: [] } },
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
