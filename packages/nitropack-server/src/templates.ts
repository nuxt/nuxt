import type { NuxtTemplate, TSReference } from 'nuxt/schema'
import { isAbsolute, join, relative } from 'pathe'

export const nitroSchemaTemplate: NuxtTemplate = {
  filename: 'types/nitro-nuxt.d.ts',
  dependsOn: [],
  async getContents ({ nuxt }) {
    const references = [] as TSReference[]
    const declarations = [] as string[]
    await nuxt.callHook('nitro:prepare:types', { references, declarations })

    const typesDir = join(nuxt.options.buildDir, 'types')
    const lines = [
      ...references.map(ref => renderReference(ref, typesDir)),
      ...declarations,
    ]

    return /* typescript */`
${lines.join('\n')}

import type { RouteRuleConfigExtensions, RuntimeConfig, RuntimeConfigApp } from 'nuxt/schema'
import type { DevServerLog } from '#app/types'

declare module 'nitropack' {
  interface NitroRuntimeConfig extends RuntimeConfig {}
  interface NitroRuntimeConfigApp extends RuntimeConfigApp {}
  interface NitroRouteConfig extends RouteRuleConfigExtensions {}
  interface NitroRouteConfig {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use \`noScripts\` instead */
    experimentalNoScripts?: boolean
  }
  interface NitroRouteRules {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use \`noScripts\` instead */
    experimentalNoScripts?: boolean
    appMiddleware?: Record<string, boolean>
    appLayout?: string | false
  }
  interface NitroRuntimeHooks {
    'dev:ssr-logs': (ctx: { logs: DevServerLog[], path: string }) => void | Promise<void>
  }
}
declare module 'nitropack/types' {
  interface NitroRuntimeConfig extends RuntimeConfig {}
  interface NitroRuntimeConfigApp extends RuntimeConfigApp {}
  interface NitroRouteConfig extends RouteRuleConfigExtensions {}
  interface NitroRouteConfig {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use \`noScripts\` instead */
    experimentalNoScripts?: boolean
  }
  interface NitroRouteRules {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use \`noScripts\` instead */
    experimentalNoScripts?: boolean
    appMiddleware?: Record<string, boolean>
    appLayout?: string | false
  }
  interface NitroRuntimeHooks {
    'dev:ssr-logs': (ctx: { logs: DevServerLog[], path: string }) => void | Promise<void>
  }
}
`
  },
}

export const nitroPathsTypesTemplate: NuxtTemplate = {
  filename: 'types/nitro-paths.d.ts',
  write: true,
  getContents: () => [
    'export declare const buildAssetsDir: string',
    'export declare const buildId: string',
    'export declare const baseURL: () => string',
    'export declare const buildAssetsURL: (...path: string[]) => string',
    'export declare const publicAssetsURL: (...path: string[]) => string',
  ].join('\n'),
}

function renderReference (ref: TSReference, baseDir: string) {
  const stuff = 'path' in ref
    ? `path="${isAbsolute(ref.path) ? relative(baseDir, ref.path) : ref.path}"`
    : `types="${ref.types}"`
  return `/// <reference ${stuff} />`
}
