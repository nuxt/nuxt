import type { Nuxt } from '@nuxt/schema'
import { readNuxtVersion } from '../compatibility.ts'
import { useNuxt } from '../context.ts'
import { configDiagnostics } from '../diagnostics/config.ts'

/** A definition passed to the `schema:extend` hook of a Nuxt host that reads `nuxt.schema` files. */
interface NuxtSchemaDefinition {
  [key: string]: unknown
}

/** The `schema:extend` hook, which Nuxt 5 removed. */
interface SchemaExtendHost {
  hook (name: 'schema:extend', handler: (schemas: NuxtSchemaDefinition[]) => void): void
}

/**
 * Whether the host reads `nuxt.schema` files, which only Nuxt 5 and later dropped. A host whose
 * version cannot be read may be one of them, so it is treated as one that still does.
 */
function readsSchemaFiles (nuxt: Nuxt): boolean {
  const major = Number.parseInt(readNuxtVersion(nuxt) ?? '', 10)
  return Number.isNaN(major) || major < 5
}

/**
 * Register an app config schema with the `schema:extend` hook of a Nuxt 3 or 4 host. On Nuxt 5 and
 * later, where `nuxt.schema` files are no longer read, it reports `NUXT_B5049` and registers nothing.
 *
 * @deprecated Declare the schema in the `appConfig` option of `nuxt.config`, or pass it to `updateAppConfig()`, which types your app config and works on every Nuxt version.
 */
export function extendNuxtSchema (def: NuxtSchemaDefinition | (() => NuxtSchemaDefinition)): void {
  const nuxt = useNuxt()
  if (!readsSchemaFiles(nuxt)) {
    configDiagnostics.NUXT_B5049()
    return
  }
  const host = nuxt as unknown as SchemaExtendHost
  host.hook('schema:extend', (schemas) => {
    schemas.push(typeof def === 'function' ? def() : def)
  })
}
