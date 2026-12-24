import { spawn } from 'node:child_process'
import process from 'node:process'
import { readFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRandomPort } from 'get-port-please'
import type { Plugin } from 'vite'
import type { NuxtConfig } from 'nuxt/schema'
import { join } from 'pathe'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { SSRStylesPlugin } from '../src/plugins/ssr-styles.ts'
import { buildFixture, writeFiles } from './utils.ts'

const tmpDir = fileURLToPath(new URL('./.tmp/ssr-styles', import.meta.url))
const appStyles = ['.app{color:#123456}', '.plain{color:#654321}', 'margin:3px', 'padding:5px', 'border-width:7px']

let testId = 0
let testDir = tmpDir

const inlinedStyles = (html: string) => [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n')

function writeApp (extraFiles: Record<string, string> = {}) {
  return writeFiles(testDir, {
    'app/app.vue': [
      '<script setup>import Styled from \'./components/Styled.vue\'</script>',
      '<template><div class="app"><Styled /></div></template>',
      '<style>.app{color:#123456}</style>',
    ].join('\n'),
    'app/components/Styled.vue': [
      '<script setup>import \'./imported.css\'</script>',
      '<template><p :class="$style.moduleClass" class="plain scoped imported">styled</p></template>',
      '<style>.plain{color:#654321}</style>',
      '<style scoped>.scoped{margin:3px}</style>',
      '<style module>.moduleClass{padding:5px}</style>',
    ].join('\n'),
    'app/components/imported.css': '.imported{border-width:7px}',
    ...extraFiles,
  })
}

async function build (overrides: NuxtConfig = {}, plugins: Plugin[] = []) {
  const ssrTransforms: string[] = []
  const envPlugins: Record<string, string[]> = {}
  const recorder: Plugin = {
    name: 'record-ssr-transforms',
    buildStart () {
      envPlugins[this.environment.name] = this.environment.plugins.map(p => p.name)
    },
    transform (_code, id) {
      if (this.environment.name === 'ssr') {
        ssrTransforms.push(id)
      }
    },
  }

  await buildFixture(testDir, { ssr: true, features: { inlineStyles: true }, ...overrides, vite: { plugins: [recorder, ...plugins] } })
  return { ssrTransforms, envPlugins }
}

function rewireClientEntry (wrapperPath: string): Plugin {
  return {
    name: 'test:rewire-client-entry',
    configEnvironment (name) {
      if (name === 'client') {
        return { build: { rolldownOptions: { input: { entry: wrapperPath } } } }
      }
    },
  }
}

async function render () {
  const port = await getRandomPort('127.0.0.1')
  const server = spawn(process.execPath, [join(testDir, '.output/server/index.mjs')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: 'ignore',
  })
  try {
    for (let i = 0; i < 100; i++) {
      const html = await fetch(`http://127.0.0.1:${port}/`).then(r => r.text()).catch(() => undefined)
      if (html) { return html }
      await sleep(100)
    }
    throw new Error('server did not start')
  } finally {
    server.kill()
  }
}

describe('ssr styles', () => {
  beforeAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  beforeEach(() => {
    testDir = join(tmpDir, String(++testId))
  })

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('compiles only the style blocks the server build reads', async () => {
    await writeApp()

    const { ssrTransforms } = await build()
    const styleTransforms = ssrTransforms.filter(id => id.includes('type=style'))
    expect(styleTransforms.filter(id => !id.includes('&inline&used&') && !id.includes('.module.'))).toEqual([])

    const html = await render()
    const inlined = inlinedStyles(html)
    for (const css of appStyles) {
      expect(inlined).toContain(css)
    }
    expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/)
    expect(html).toMatch(/<p class="[^"]*_moduleClass_/)
  }, 240 * 1000)

  it('inlines styles and links the entry when the server build transforms components before the client build finishes', async () => {
    await writeApp()

    let ssrTransformedStyled!: () => void
    const ssrTransformedStyledPromise = new Promise<void>((resolve) => { ssrTransformedStyled = resolve })
    let clientBuilt = false
    let ssrTransformedBeforeClient = false
    await build({}, [{
      name: 'test:client-waits-for-ssr-transform',
      async generateBundle () {
        if (this.environment.name === 'client') {
          await Promise.race([ssrTransformedStyledPromise, sleep(30_000)])
          clientBuilt = true
        }
      },
      transform (_code, id) {
        if (this.environment.name === 'ssr' && id.endsWith('Styled.vue')) {
          ssrTransformedBeforeClient ||= !clientBuilt
          ssrTransformedStyled()
        }
      },
    }])
    expect(ssrTransformedBeforeClient).toBe(true)

    const html = await render()
    expect(html).toMatch(/<script type="importmap">\{"imports":\{"#entry":"[^"]+\.js"\}\}<\/script>/)
    const inlined = inlinedStyles(html)
    for (const css of appStyles) {
      expect(inlined).toContain(css)
    }
    expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/)
  }, 240 * 1000)

  it('loads the server module graph without waiting for the client build when styles are not inlined', async () => {
    await writeApp()

    let ssrLoaded!: () => void
    const ssrLoadedPromise = new Promise<void>((resolve) => { ssrLoaded = resolve })
    let clientBuilt = false
    let ssrLoadedBeforeClient = false
    await build({ features: { inlineStyles: false } }, [{
      name: 'test:client-waits-for-ssr-graph',
      async generateBundle () {
        if (this.environment.name === 'client') {
          await Promise.race([ssrLoadedPromise, sleep(30_000)])
          clientBuilt = true
        }
      },
      buildEnd () {
        if (this.environment.name === 'ssr') {
          ssrLoadedBeforeClient = !clientBuilt
          ssrLoaded()
        }
      },
    }])
    expect(ssrLoadedBeforeClient).toBe(true)

    const html = await render()
    expect(html).toMatch(/<script type="importmap">\{"imports":\{"#entry":"[^"]+\.js"\}\}<\/script>/)
  }, 240 * 1000)

  it('fails when the client build waits for the client build', async () => {
    await writeApp()

    await withDiagnosticsAsync(() => expect(build({}, [{
      name: 'test:client-waits-for-client-build',
      transform (code, id) {
        if (this.environment.name === 'client' && id.endsWith('app.vue')) {
          return `${code}\nimport ${JSON.stringify('\0nuxt:ssr-styles:client-build')}`
        }
      },
    }])).rejects.toThrow('NUXT_B7038'), 'NUXT_B7038')
  }, 240 * 1000)

  it('fails when the server entry is not transformed while the client is building', async () => {
    await writeApp({ 'server-entry.mjs': 'export default {}' })

    await withDiagnosticsAsync(() => expect(build({}, [{
      name: 'test:replace-server-entry',
      configResolved (config) {
        config.environments.ssr!.build.rolldownOptions.input = join(testDir, 'server-entry.mjs')
      },
    }])).rejects.toThrow('NUXT_B7039'), 'NUXT_B7039')
  }, 240 * 1000)

  it.each([false, true])('inlines global CSS when a module rewires the client entry (asyncEntry: %s)', async (asyncEntry) => {
    await writeFiles(testDir, {
      'app/app.vue': '<template><div class="rewired">app</div></template>',
      'app/assets/main.css': '.rewired{color:#abcdef}',
      'app/entry-wrapper.mjs': 'import \'#app/entry\'',
    })

    await build(
      { experimental: { asyncEntry }, css: ['~/assets/main.css'] },
      [rewireClientEntry(join(testDir, 'app/entry-wrapper.mjs'))],
    )

    const html = await render()
    expect(inlinedStyles(html)).toContain('.rewired{color:#abcdef}')
  }, 240 * 1000)

  it('skips bare SSR CSS compilation while retaining CSS modules, inline imports, and aliased CSS modules', async () => {
    await writeApp({
      'app/global.css': '.global-marker{color:#abcdef}',
      'app/assets/aliased.css': '.aliased-marker{padding:17px}',
      'app/named.module.css': '.namedMarker{padding:11px}',
      'app/raw.css': '.raw-marker{margin:13px}',
      'app/pages/index.vue': [
        '<script setup>import "~/assets/aliased.css"</script>',
        '<template><span class="aliased-marker">index</span></template>',
      ].join('\n'),
      'app/pages/other.vue': [
        '<script setup>import "~/assets/aliased.css"</script>',
        '<template><span class="aliased-marker">other</span></template>',
      ].join('\n'),
      'node_modules/theme/package.json': JSON.stringify({ name: 'theme', version: '1.0.0', exports: { './theme.css': './theme.module.css' } }),
      'node_modules/theme/theme.module.css': '.exported{color:#112233}',
      'app/app.vue': [
        '<script setup>',
        'import Styled from "./components/Styled.vue"',
        'import "./global.css"',
        'import classes from "./named.module.css"',
        'import raw from "./raw.css?inline"',
        'import theme from "theme/theme.css"',
        '</script>',
        '<template><div class="global-marker" :class="[classes.namedMarker, theme.exported]"><Styled /><NuxtPage /><pre>{{ raw }}</pre></div></template>',
      ].join('\n'),
    })

    const { ssrTransforms: transforms } = await build()
    expect(transforms.filter(id => /\/(?:global|imported|aliased)\.css$/.test(id))).toEqual([])
    expect(transforms.some(id => id.includes('named.module.css'))).toBe(true)
    expect(transforms.some(id => id.includes('raw.css?inline'))).toBe(true)
    expect(transforms.some(id => id.includes('theme.module.css'))).toBe(true)

    const html = await render()
    const styles = inlinedStyles(html)
    expect(styles).toContain('.global-marker{color:#abcdef}')
    expect(styles).toContain('.aliased-marker{padding:17px}')
    expect(styles).toContain('border-width:7px')
    expect(html).toContain('<pre>.raw-marker{margin:13px}</pre>')
  }, 240 * 1000)

  it('inlines styles when ssr is false and inlineStyles is true', async () => {
    await writeApp({ 'app/assets/main.css': '.spa-global{color:#abcdef}' })

    const { envPlugins } = await build({ ssr: false, features: { inlineStyles: true }, css: ['~/assets/main.css'] })

    expect(envPlugins.client).toContain('nuxt:ssr-styles:client')
    expect(envPlugins.ssr).toContain('nuxt:ssr-styles:ssr')

    const html = await render()
    const inlined = inlinedStyles(html)
    for (const css of ['.spa-global{color:#abcdef}', ...appStyles]) {
      expect(inlined).toContain(css)
    }
    expect(html).not.toMatch(/<link[^>]+rel="stylesheet"/)
  }, 240 * 1000)

  it('keeps global CSS rejected by an inlineStyles predicate in the client stylesheet when ssr is false', async () => {
    await writeApp({
      'app/assets/keep-linked-1.css': '.keep-linked-1{color:#123457}',
      'app/assets/keep-linked-2.css': '.keep-linked-2{color:#123458}',
      'app/assets/inline-me.css': '.inline-me{color:#abcdef}',
    })

    await build({
      ssr: false,
      css: ['~/assets/keep-linked-1.css', '~/assets/inline-me.css', '~/assets/keep-linked-2.css'],
      features: { inlineStyles: id => !!id && !id.includes('keep-linked') },
    })

    const html = await render()
    const inlined = inlinedStyles(html)
    expect(inlined).toContain('.inline-me{color:#abcdef}')
    expect(inlined).not.toContain('.keep-linked')

    const href = html.match(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/)?.[1]
    expect(href).toBeDefined()
    const linked = await readFile(join(testDir, '.output/public', href!.replace(/^\//, '')), 'utf-8')
    expect(linked).toContain('.keep-linked-1{color:#123457}')
    expect(linked).toContain('.keep-linked-2{color:#123458}')
    expect(linked.indexOf('.keep-linked-1')).toBeLessThan(linked.indexOf('.keep-linked-2'))
    expect(linked).not.toContain('.inline-me')
  }, 240 * 1000)

  it('skips ssr styles plugin when ssr is false and inlineStyles is not enabled', async () => {
    await writeApp()

    const { envPlugins } = await build({ ssr: false, features: {} })

    expect(envPlugins.client).not.toContain('nuxt:ssr-styles:client')
    expect(envPlugins.ssr).not.toContain('nuxt:ssr-styles:ssr')

    const html = await render()
    expect(inlinedStyles(html)).toBe('')
    expect(html).toMatch(/<link[^>]+rel="stylesheet"/)
  }, 240 * 1000)
})

describe('SSRStylesPlugin SSR resolution and extraction', () => {
  function createSSRPlugin (components: Array<{ island?: boolean, filePath: string }> = [], ssrEmitAssets = false) {
    const plugin = SSRStylesPlugin({
      options: {
        dev: false,
        srcDir: '/project',
        buildDir: '/project/.nuxt',
        features: { inlineStyles: true },
        css: [],
        _noScriptsPageSources: [],
      },
      apps: { default: { components, pages: [] } },
      hook: vi.fn(),
    } as any) as any
    return plugin.applyToEnvironment({ name: 'ssr', config: { build: { ssrEmitAssets } } })
  }

  it.each([
    '/project/theme.js',
    '/project/styles.css.ts',
    '/project/theme.css?raw',
    '/project/theme.css?url',
    '/project/theme.module.css',
    '\0virtual:theme.css',
    'virtual:theme.css',
  ])('does not stub CSS-like requests that resolve to %s', async (resolvedId) => {
    const ssr = createSSRPlugin()
    const resolved = { id: resolvedId }
    const result = await ssr.resolveId.handler.call(
      { resolve: vi.fn().mockResolvedValue(resolved) },
      'theme/theme.css',
      '/project/app.vue',
      {},
    )
    expect(result).toEqual(resolved)
  })

  it('does not stub bare SSR CSS when build.ssrEmitAssets is enabled', async () => {
    const ssr = createSSRPlugin([], true)
    const resolved = { id: '/project/global.css' }
    const result = await ssr.resolveId.handler.call(
      { resolve: vi.fn().mockResolvedValue(resolved) },
      './global.css',
      '/project/app.vue',
      {},
    )
    expect(result).toEqual({ ...resolved, moduleSideEffects: false })
  })

  it.each([
    'import "./island.css";',
    String.raw`import "./island.\x63ss";`,
    String.raw`import "./island.\u0063ss";`,
    'import "./island.c\\\nss";',
    'import // comment\u2028 "./island.\\x63ss";',
    'import /* c */ "./island.\\x63ss";',
    '`import /* `; import "./island.\\x63ss";',
    'const a = `import /*/*//*/`; import /*//*/ "./island.\\x63ss";',
  ])('extracts CSS from static import %s', async (code) => {
    const ssr = createSSRPlugin([{ island: true, filePath: '/project/Island.vue' }])
    const emitFile = vi.fn().mockReturnValue('style-ref')
    await ssr.transform.handler.call({
      resolve: vi.fn((source: string) => Promise.resolve({ id: source.startsWith('./') ? '/project/' + source.slice(2) : source })),
      emitFile,
      warn: vi.fn(),
      parse: vi.fn(),
    }, code, '/project/Island.vue')
    expect(emitFile).toHaveBeenCalledWith(expect.objectContaining({
      type: 'chunk',
      id: '/project/island.css?inline&used',
    }))
  })
})
