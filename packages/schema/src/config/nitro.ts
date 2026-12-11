import type { NitroLegacyOptions, ResolvedNitroLegacyOptions } from '../types/nitro.ts'
import type { Nuxt } from '../types/nuxt.ts'
import { type ResolverGetter, defineResolvers } from '../utils/definition.ts'
import { schemaDiagnostics } from '../diagnostics.ts'

type ServerBuilder = '@nuxt/nitro-server' | '@nuxt/vite-server' | (string & {}) | { bundle: (nuxt: Nuxt) => Promise<void> }

const serverBuilders = {
  nitro: '@nuxt/nitro-server',
  vite: '@nuxt/vite-server',
} as const

export default defineResolvers({
  server: {
    builder: {
      $resolve: (val: unknown): ServerBuilder => {
        if (typeof val === 'string') {
          return serverBuilders[val as keyof typeof serverBuilders] ?? val
        }
        if (val && typeof val === 'object' && 'bundle' in val) {
          return val as { bundle: (nuxt: Nuxt) => Promise<void> }
        }
        return '@nuxt/nitro-server'
      },
    },
  },
  nitro: {
    runtimeConfig: {
      $resolve: (val: unknown) => val && typeof val === 'object' && !Array.isArray(val) ? val : {},
    },
    routeRules: {
      $resolve: async (val: unknown, get: ResolverGetter) => {
        return {
          ...await get('routeRules'),
          ...(val && typeof val === 'object' ? val : {}),
        }
      },
    },
    prerender: {
      $resolve: async (val, get) => {
        const prerender = await get('prerender')
        const override: Record<string, unknown> = val && typeof val === 'object' ? val as Record<string, unknown> : {}
        const resolved: Record<string, unknown> = { ...prerender, ...override }
        for (const key of ['routes', 'ignore'] as const) {
          const topLevel: unknown = prerender && typeof prerender === 'object' ? prerender[key] : undefined
          if (Array.isArray(topLevel) && Array.isArray(override[key])) {
            resolved[key] = [...new Set([...topLevel, ...override[key]])]
            schemaDiagnostics.NUXT_B5042({ option: `prerender.${key}` })
          }
        }
        return resolved
      },
    },
  },
  routeRules: {},
  nitroLegacy: {
    $resolve: async (val: unknown, get: ResolverGetter): Promise<ResolvedNitroLegacyOptions> => {
      const input = val === true || (val && typeof val === 'object') ? val : await defaultNitroLegacy(val, get)
      const enabled = input !== false
      const toggles: NitroLegacyOptions = input && typeof input === 'object' ? input : {}
      return {
        imports: toggles.imports ?? enabled,
        h3: toggles.h3 ?? enabled,
        specifiers: toggles.specifiers ?? enabled,
        runtimeConfig: toggles.runtimeConfig ?? enabled,
        config: toggles.config ?? enabled,
      }
    },
  },
  prerender: {},
  serverHandlers: [],
  devServerHandlers: [],
  _serverPlugins: [],
  _rendererPlugins: [],
  _serverTemplates: {},
  tracingChannel: {
    $resolve: (val: unknown) => {
      if (val === true) {
        return { nuxt: true, srvx: true, h3: true, unstorage: true }
      }
      if (val && typeof val === 'object') {
        return {
          nuxt: true,
          srvx: true,
          h3: true,
          unstorage: true,
          ...val,
        }
      }
      return false
    },
  },
})

async function defaultNitroLegacy (val: unknown, get: ResolverGetter): Promise<boolean | NitroLegacyOptions> {
  if (val === false || await get('_nitroMajor') !== 3 || await get('future.compatibilityVersion') >= 5) {
    return false
  }
  return await get('experimental.nitroAutoImports') === false ? { imports: false } : true
}
