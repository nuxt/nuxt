import { resolveModuleExportNames } from '@nuxt/kit/internal'
import type { ResolvedNitroLegacyOptions } from '@nuxt/schema'

import { compatRuntimePath, getLegacyH3ShimPath, getLegacyRuntimeConfigPath } from './paths.ts'

export interface LegacyImportsPreset {
  from: string
  imports: Array<string | { name: string, as?: string, typeFrom?: string }>
}

/** The default server auto-import presets, which the `nitroLegacy` toggles redirect names of. */
export interface ServerImportsBase {
  /** The portable `nuxt/server` surface. */
  portable: { from: string, imports: string[] }
  /** The Nitro v2 names of Nitro v3 helpers. */
  v2: LegacyImportsPreset[]
  /** h3's remaining helpers, from `nitro/h3`. */
  h3: () => Promise<{ from: string, imports: string[] }>
  /** The module `useAppConfig` is imported from. */
  appConfig: string
}

let h3ExportNames: Promise<string[]> | undefined

/** The lowercase helper names `nitro/h3` exports, resolved once per process. */
export function getH3ExportNames (): Promise<string[]> {
  return h3ExportNames ||= resolveModuleExportNames('nitro/h3', { url: import.meta.url })
    .then(names => names.filter(n => !/^[A-Z]/.test(n) && n !== 'use'))
}

/** v1-only h3 helpers, which are provided by the compat shim rather than `nitro/h3`. */
const h3V1Imports = ['send', 'sendError', 'splitCookiesString', 'isStream', 'isWebResponse', 'defineRequestMiddleware', 'defineResponseMiddleware', 'toWebRequest']

/** The portable surface with individual names redirected to another module. */
function getNuxtServerImportsPreset (portable: ServerImportsBase['portable'], overrides: Record<string, string>): Array<{ from: string, imports: string[] }> {
  const grouped = new Map<string, string[]>()
  for (const name of portable.imports) {
    const from = overrides[name] ?? portable.from
    const names = grouped.get(from)
    if (names) {
      names.push(name)
    } else {
      grouped.set(from, [name])
    }
  }
  return [...grouped].map(([from, imports]) => ({ from, imports }))
}

/** The Nitro v2 auto-import names that only the compat runtime provides, with no Nitro v3 export to import instead. */
export function getLegacyOnlyImportsPreset (): LegacyImportsPreset[] {
  return [
    { from: compatRuntimePath('render'), imports: ['defineRenderHandler'] },
    { from: compatRuntimePath('event'), imports: ['useEvent'] },
  ]
}

/** The Nitro v2 auto-import names implemented by the compat runtime rather than by Nitro v3. */
function getLegacyImportsPreset (appConfig: string): Array<LegacyImportsPreset & { priority?: number }> {
  return [
    ...getLegacyOnlyImportsPreset(),
    { from: appConfig, imports: [{ name: 'useAppConfig', typeFrom: 'nuxt/server' }], priority: -1 },
  ]
}

const LEGACY_CACHE_NAMES = ['defineCachedFunction', 'cachedFunction', 'defineCachedEventHandler', 'cachedEventHandler']

/** The Nitro v2 names, with the cached handler and function helpers from the compat runtime. */
function getV2ImportsPreset (v2: LegacyImportsPreset[]): LegacyImportsPreset[] {
  return [
    ...v2.map(preset => ({
      from: preset.from,
      imports: preset.imports.filter((entry) => {
        const name = typeof entry === 'string' ? entry : entry.as ?? entry.name
        return !LEGACY_CACHE_NAMES.includes(name)
      }),
    })),
    { from: compatRuntimePath('cache'), imports: LEGACY_CACHE_NAMES },
  ]
}

/** The portable names that take Nitro v2 semantics under the given toggles, and where each comes from. */
async function getLegacyImportOverrides (portable: ServerImportsBase['portable'], legacy: Pick<ResolvedNitroLegacyOptions, 'h3' | 'runtimeConfig'>): Promise<Record<string, string>> {
  const overrides: Record<string, string> = {}
  if (legacy.h3) {
    const h3Names = new Set(await getH3ExportNames())
    for (const name of portable.imports) {
      // h3 v1 has no `defineHandler`, so code calling it was written for `nuxt/server`
      if (name !== 'defineHandler' && h3Names.has(name)) {
        overrides[name] = getLegacyH3ShimPath()
      }
    }
  }
  if (legacy.runtimeConfig) {
    overrides.useRuntimeConfig = getLegacyRuntimeConfigPath()
  }
  return overrides
}

/**
 * The server auto-import presets, with the names the `nitroLegacy` toggles affect
 * redirected to their Nitro v2 implementations. With every toggle off, the default list.
 */
export async function getServerImportsPresets (legacy: ResolvedNitroLegacyOptions, base: ServerImportsBase): Promise<Array<LegacyImportsPreset & { priority?: number }>> {
  const h3 = await base.h3()
  return [
    ...getNuxtServerImportsPreset(base.portable, await getLegacyImportOverrides(base.portable, legacy)),
    ...legacy.h3 || legacy.config ? getV2ImportsPreset(base.v2) : base.v2,
    ...legacy.imports ? getLegacyImportsPreset(base.appConfig) : [],
    legacy.h3 ? { from: getLegacyH3ShimPath(), imports: [...h3.imports, ...h3V1Imports] } : h3,
  ]
}
