import { describe, expect, it, vi } from 'vitest'
import { stripVTControlCharacters } from 'node:util'
import { resolve } from 'pathe'
import { addServerTemplate, defineNuxtModule, loadNuxt, nuxtCtx, tryUseNuxt, useNuxt } from '@nuxt/kit'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { Nitro, NitroConfig } from 'nitropack/types'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

async function withNitro<T> (overrides: NuxtConfig, fn: (nitro: Nitro, nitroConfig: NitroConfig, nuxt: Nuxt) => T | Promise<T>) {
  let nitroConfig: NitroConfig | undefined
  let nitro: Nitro | undefined
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    dev: overrides.dev,
    ready: true,
    overrides: {
      ...overrides,
      server: { builder: '@nuxt/nitropack-server', ...overrides.server },
      hooks: {
        'nitro:config' (config) {
          nitroConfig = config
        },
        'nitro:init' (_nitro) {
          nitro = _nitro
        },
      },
    },
  })
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const globalNuxt = nuxtCtx.tryUse()
  try {
    if (globalNuxt) {
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      nuxtCtx.unset()
    }
    return await fn(nitro!, nitroConfig!, nuxt)
  } finally {
    try {
      await nuxt.close()
    } finally {
      if (globalNuxt && globalNuxt !== nuxt) {
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        nuxtCtx.set(globalNuxt, true)
      }
    }
  }
}

const render = (entry: string | (() => string | Promise<string>) | undefined) =>
  Promise.resolve().then(() => typeof entry === 'function' ? entry() : entry)

describe('nitro virtual templates', () => {
  it('renders a template that needs the Nuxt context, warning once and rendering it once', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const needsContext = '#test/needs-context.mjs'
    const plain = '#test/plain.mjs'
    let renders = 0

    await withNitro({
      nitro: {
        virtual: {
          [needsContext]: () => {
            renders++
            return `export const rootDir = ${JSON.stringify(useNuxt().options.rootDir)}`
          },
          [plain]: () => 'export const plain = true',
        },
      },
    }, async (nitro, _nitroConfig, nuxt) => {
      await expect(render(nitro.options.virtual[needsContext])).resolves.toContain(nuxt.options.rootDir)
      await expect(render(nitro.options.virtual[needsContext])).resolves.toContain(nuxt.options.rootDir)
      expect((nitro.options.virtual[plain] as () => string)()).toBe('export const plain = true')

      expect(renders).toBe(2)
      expect(error).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(stripVTControlCharacters(String(warn.mock.calls[0]![0]))).toContain(`\`${needsContext}\``)
    })
  }, 60_000)

  it('reads the Nuxt instance from a template that registers a hook', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const specifier = '#test/hooks.mjs'
    const registered = vi.fn()

    await withNitro({
      nitro: {
        virtual: {
          [specifier]: () => {
            useNuxt().hook('build:before', registered)
            return 'export const hooks = true'
          },
        },
      },
    }, async (nitro, _nitroConfig, nuxt) => {
      await expect(render(nitro.options.virtual[specifier])).resolves.toBe('export const hooks = true')
      await nuxt.callHook('build:before')

      expect(registered).toHaveBeenCalledTimes(1)
    })
  }, 60_000)

  it('renders an async template that needs the Nuxt context', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const specifier = '#test/async.mjs'

    await withNitro({
      nitro: {
        virtual: {
          [specifier]: async () => {
            await new Promise(resolve => setTimeout(resolve, 5))
            const { options } = useNuxt()
            await Promise.resolve()
            return `export const rootDir = ${JSON.stringify(options.rootDir)}`
          },
        },
      },
    }, async (nitro, _nitroConfig, nuxt) => {
      await expect(render(nitro.options.virtual[specifier])).resolves.toContain(nuxt.options.rootDir)

      expect(warn).toHaveBeenCalledTimes(1)
    })
  }, 60_000)

  it('renders templates that are registered from nitro hooks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fromConfig = '#test/from-config.mjs'
    const fromInit = '#test/from-init.mjs'
    const contents = () => `export const rootDir = ${JSON.stringify(useNuxt().options.rootDir)}`

    const registerTemplates = defineNuxtModule({
      setup (_options, nuxt) {
        nuxt.hook('nitro:config', (config) => {
          config.virtual ||= {}
          config.virtual[fromConfig] = contents
        })
        nuxt.hook('nitro:init', (nitro) => {
          nitro.options.virtual[fromInit] = contents
        })
      },
    })

    await withNitro({ modules: [registerTemplates] }, async (nitro, _nitroConfig, nuxt) => {
      await expect(render(nitro.options.virtual[fromConfig])).resolves.toContain(nuxt.options.rootDir)
      await expect(render(nitro.options.virtual[fromInit])).resolves.toContain(nuxt.options.rootDir)

      expect(warn).toHaveBeenCalledTimes(2)
    })
  }, 60_000)

  it('renders a server template through the nitro virtual module', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const filename = '#test/server-template.mjs'
    const needsContext = defineNuxtModule({
      setup () {
        addServerTemplate({
          filename,
          getContents: () => `export const dev = ${useNuxt().options.dev}`,
        })
      },
    })

    await withNitro({ modules: [needsContext] }, async (nitro) => {
      await expect(render(nitro.options.virtual[filename])).resolves.toBe('export const dev = false')

      expect(warn).toHaveBeenCalledTimes(1)
      expect(stripVTControlCharacters(String(warn.mock.calls[0]![0]))).toContain(`\`${filename}\``)
    })
  }, 60_000)

  it('renders a server template for the dev server', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const filename = '#test/dev-server-template.mjs'
    const needsContext = defineNuxtModule({
      setup () {
        addServerTemplate({
          filename,
          getContents: () => `export const dev = ${useNuxt().options.dev}`,
        })
      },
    })

    await withNitro({ modules: [needsContext] }, async (_nitro, _nitroConfig, nuxt) => {
      await expect(render(nuxt.options._serverTemplates[filename])).resolves.toBe('export const dev = false')

      expect(warn).toHaveBeenCalledTimes(1)
      expect(stripVTControlCharacters(String(warn.mock.calls[0]![0]))).toContain(`\`${filename}\``)
    })
  }, 60_000)

  it('uses the context that is already active', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const specifier = '#test/in-context.mjs'
    let activeInstance: Nuxt | null = null

    await withNitro({
      nitro: {
        virtual: {
          [specifier]: () => {
            activeInstance = tryUseNuxt()
            return 'export const inContext = true'
          },
        },
      },
    }, async (nitro, _nitroConfig, nuxt) => {
      await expect(nuxt.runWithContext(() => render(nitro.options.virtual[specifier]))).resolves.toBe('export const inContext = true')

      expect(activeInstance).toBe(nuxt)
      expect(warn).not.toHaveBeenCalled()
    })
  }, 60_000)

  it('renders the templates Nuxt registers itself without a context', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await withNitro({}, async (nitro, _nitroConfig, nuxt) => {
      nuxt.buildOutputs.entryIds = () => String(tryUseNuxt())

      await expect(render(nitro.options.virtual['nuxt/internal/entry-ids'])).resolves.toBe('null')
      expect(warn).not.toHaveBeenCalled()
    })
  }, 60_000)

  it('keeps a template error that is not about the Nuxt context', async () => {
    await withNitro({
      nitro: { virtual: { '#test/throws.mjs': () => { throw new Error('template failed') } } },
    }, async (nitro) => {
      await expect(render(nitro.options.virtual['#test/throws.mjs'])).rejects.toThrow('template failed')
    })
  }, 60_000)
})
