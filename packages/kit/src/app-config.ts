import { defu } from 'defu'
import { useNuxt } from './context.ts'
import { extractModuleRuntimeConfigSchemas, findRuntimeConfigSchema, restoreRuntimeConfigSchemaNulls, stripRuntimeConfigSchemas } from './internal/runtime-config.ts'

/**
 * Update Nuxt app configuration.
 *
 * A value can be a [Standard Schema](https://standardschema.dev) that implements Standard JSON
 * Schema, which sets the type of the value and its default. A value already in the app config,
 * such as one set in `nuxt.config`, becomes the default of the schema, and a schema declared in
 * `nuxt.config` at the same path takes precedence. On versions of Nuxt without support for app
 * config schemas, a schema is replaced by its default value.
 *
 * @example
 * ```ts
 * updateAppConfig({
 *   myModule: z.object({ size: z.string().default('1em') }),
 * })
 * ```
 * @since 4.5.0
 */
export function updateAppConfig (appConfig: Record<string, unknown>): void {
  const nuxt = useNuxt()
  const current = nuxt.options.appConfig
  if (findRuntimeConfigSchema(appConfig)) {
    const entries = nuxt.options._appConfigSchemas
    if (Array.isArray(entries)) {
      const previous = new Set(entries)
      appConfig = extractModuleRuntimeConfigSchemas(appConfig, current, entries, 'appConfig')
      const merged = defu(appConfig, current)
      restoreRuntimeConfigSchemaNulls(merged, appConfig, entries.filter(entry => !previous.has(entry)))
      Object.assign(current, merged)
      return
    }
    appConfig = stripRuntimeConfigSchemas(appConfig, current, 'appConfig')
  }
  Object.assign(current, defu(appConfig, current))
}
