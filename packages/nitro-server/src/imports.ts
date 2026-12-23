import { resolve } from 'pathe'
import { resolveModuleExportNames } from '@nuxt/kit/internal'

import type { ServerImportsBase } from '@nuxt/nitro-compat'
import { distDir } from './utils.ts'

// TODO: defineRenderHandler and useEvent
export const v2ImportsPreset = [
  // `getRouteRules` and `useRuntimeConfig` are auto-imported from `nuxt/server`
  {
    from: 'nitro/app',
    imports: ['useNitroApp'],
  },
  {
    from: 'nitro',
    imports: [
      'defineRouteMeta',
      {
        name: 'defineErrorHandler',
        as: 'defineNitroErrorHandler',
      },
      {
        name: 'definePlugin',
        as: 'defineNitroPlugin',
      },
      {
        name: 'definePlugin',
        as: 'nitroPlugin',
      },
    ],
  },
  {
    from: 'nitro/cache',
    imports: [
      'defineCachedFunction',
      { name: 'defineCachedFunction', as: 'cachedFunction' },
      'defineCachedHandler',
      { name: 'defineCachedHandler', as: 'defineCachedEventHandler' },
      { name: 'defineCachedHandler', as: 'cachedEventHandler' },
    ],
  },
  {
    from: 'nitro/kv',
    imports: ['useKV', { name: 'useKV', as: 'useStorage' }],
  },
  {
    from: 'nitro/task',
    imports: ['defineTask', 'runTask'],
  },
]

/**
 * The portable server surface, auto-imported in preference to h3's equivalents, so that
 * code written without an import statement is code that survives an h3 or Nitro major.
 *
 * An explicit list rather than one resolved from the module, because which names are
 * auto-imported is a compatibility promise and should change deliberately.
 */
export const nuxtServerImportsPreset = {
  from: 'nuxt/server',
  imports: [
    'clearSession',
    'createError',
    'defineEventHandler',
    'defineHandler',
    'deleteCookie',
    'deriveSecret',
    'getCookie',
    'getCspNonce',
    'getPrerenderCspHeaders',
    'getQuery',
    'getRequestHeader',
    'getRequestHeaders',
    'getRequestHost',
    'getRequestIP',
    'getRequestProtocol',
    'getRequestURL',
    'getRouteRules',
    'getRouterParam',
    'getRouterParams',
    'getSession',
    'getValidatedQuery',
    'handleCors',
    'isNuxtError',
    'matchRouteRules',
    'parseCookies',
    'readBody',
    'readValidatedBody',
    'sendRedirect',
    'serverFetch',
    'setCookie',
    'setResponseStatus',
    'updateSession',
    'useRuntimeConfig',
    'useServerHooks',
    'useSession',
  ],
}

let h3ExportNames: Promise<string[]> | undefined

/** The lowercase helper names `nitro/h3` exports, resolved once per process. */
function getH3ExportNames (): Promise<string[]> {
  return h3ExportNames ||= resolveModuleExportNames('nitro/h3', { url: import.meta.url })
    .then(names => names.filter(n => !/^[A-Z]/.test(n) && n !== 'use'))
}

/**
 * h3's remaining helpers, for code that reaches past the portable surface. Names
 * `nuxt/server` provides are dropped, so which module a name resolves to does not depend
 * on the order the presets are applied in.
 */
export async function getH3ImportsPreset (): Promise<{ from: string, imports: string[] }> {
  const portable = new Set(nuxtServerImportsPreset.imports)
  const imports = (await getH3ExportNames()).filter(n => !portable.has(n))
  return { from: 'nitro/h3', imports }
}

/** The default server auto-import presets, as the compatibility layer redirects them. */
export const serverImportsBase: ServerImportsBase = {
  portable: nuxtServerImportsPreset,
  v2: v2ImportsPreset,
  h3: getH3ImportsPreset,
  appConfig: resolve(distDir, 'runtime/utils/app-config'),
}
