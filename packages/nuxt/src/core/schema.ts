import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { join, relative, resolve } from 'pathe'
import { defu } from 'defu'
import { debounce } from 'perfect-debounce'
import { addTypeTemplate, createIsIgnored, createResolver, defineNuxtModule, directoryToURL, ensureDependencyInstalled, getAddDependencyCommand, getLayerDirectories, importModule } from '@nuxt/kit'
import { configDiagnostics, describeMissingPackage, describeNativeImportFailure, describeUnsupportedNode, getMissingCjsGlobal, getMissingPackage, getRuntimeConfigSchema, isLoaderError, isMissingExportError, loadJiti, runtimeConfigSchemaToType, shouldReportJitiFallbackOnce } from '@nuxt/kit/internal'
import type { Nuxt } from 'nuxt/schema'
import type { AppConfigSchemaEntry, RuntimeConfigSchemaNode } from '@nuxt/schema/internal'
import type { Jiti } from 'jiti'
import { generateTypes, resolveSchema as resolveUntypedSchema } from 'untyped'
import type { Schema, SchemaDefinition } from 'untyped'
import { linkToAlias } from '../utils.ts'
import { canImportSchema, createSchemaJiti, importSchema } from './utils/schema-loader.ts'

const defineNuxtSchema = (val: any) => val

export default defineNuxtModule({
  meta: {
    name: 'nuxt:nuxt-config-schema',
  },
  async setup (_, nuxt) {
    const resolver = createResolver(import.meta.url)

    // Schema files are imported natively, with their JSDoc annotations added by an import-time
    // transform. `jiti` is only looked for when that fails or the runtime cannot run the transform,
    // and installing it is offered at most once.
    let installOffered = false
    let schemaJiti: Jiti | undefined

    async function getSchemaJiti (install: boolean) {
      if (schemaJiti) {
        return schemaJiti
      }
      const options = { rootDir: nuxt.options.rootDir, searchPaths: nuxt.options.modulesDir }
      let jiti = await loadJiti({ ...options, install: false })
      if (!jiti && install && !installOffered) {
        installOffered = true
        if (await ensureDependencyInstalled('jiti', options)) {
          jiti = await loadJiti({ ...options, install: false })
        }
      }
      return schemaJiti = jiti && createSchemaJiti(jiti, fileURLToPath(import.meta.url))
    }

    async function loadSchemaFile (filePath: string): Promise<SchemaDefinition | undefined> {
      const displayPath = linkToAlias(filePath, nuxt)
      const installCommand = () => getAddDependencyCommand('jiti', nuxt.options.rootDir, { dev: true })

      let nativeError: unknown
      if (canImportSchema) {
        try {
          return await importSchema(filePath) as SchemaDefinition
        } catch (error) {
          nativeError = error
        }
      }

      const missingPackage = getMissingPackage(nativeError, nuxt.options.alias)
      // Whether jiti is the answer, or the file simply has a bug that a second loader will repeat.
      // Only the former is worth offering to install jiti for. jiti may find a package the project
      // does not depend on, which only hides the problem.
      const jitiCanHelp = !canImportSchema || (!missingPackage && (isLoaderError(nativeError) || !!getMissingCjsGlobal(nativeError) || isMissingExportError(nativeError)))
      const jiti = await getSchemaJiti(jitiCanHelp)
      const failure = async () => ({
        filePath: displayPath,
        error: nativeError instanceof Error ? nativeError.message : String(nativeError),
        hint: missingPackage ? await describeMissingPackage(missingPackage, nuxt.options.rootDir) : describeNativeImportFailure(nativeError),
        installCommand: missingPackage ? undefined : await installCommand(),
      })
      if (!jiti) {
        if (!canImportSchema) {
          configDiagnostics.NUXT_B5019({ filePath: displayPath, installCommand: await installCommand(), hint: describeUnsupportedNode() })
        } else if (jitiCanHelp || missingPackage) {
          configDiagnostics.NUXT_B5036(await failure())
        } else {
          configDiagnostics.NUXT_B5005({ filePath: displayPath, cause: nativeError })
        }
        return
      }

      let loaded: SchemaDefinition
      try {
        // TODO: fix type for second argument of `import`
        loaded = await jiti.import(filePath, { default: true }) as SchemaDefinition
      } catch (jitiError) {
        if (missingPackage) {
          configDiagnostics.NUXT_B5036(await failure())
        } else {
          configDiagnostics.NUXT_B5005({ filePath: displayPath, cause: jitiCanHelp ? jitiError : nativeError })
        }
        return
      }
      if (canImportSchema && shouldReportJitiFallbackOnce(filePath, nuxt.options.rootDir, nuxt.options.future.compatibilityVersion, !!missingPackage)) {
        configDiagnostics.NUXT_B5037(await failure())
      }
      return loaded
    }

    addTypeTemplate({
      filename: 'types/app-config-schema.d.ts',
      dependsOn: [],
      getContents: ({ nuxt }) => renderAppConfigSchemaTypes(nuxt),
    }, { nuxt: true, node: true, shared: true, nitro: true })

    // Register module types
    nuxt.hook('prepare:types', async (ctx) => {
      ctx.references.push({ path: 'schema/nuxt.schema.d.ts' })
      ctx.sharedReferences.push({ path: 'schema/nuxt.schema.d.ts' })
      ctx.nodeReferences.push({ path: 'schema/nuxt.schema.d.ts' })

      const typesDir = nuxt.options.typesDir || nuxt.options.buildDir
      ctx.nodeTsConfig.include ||= []
      ctx.nodeTsConfig.include.push(
        relative(typesDir, join(nuxt.options.rootDir, 'nuxt.schema.*')),
        relative(typesDir, join(nuxt.options.rootDir, 'layers/*/nuxt.schema.*')),
      )

      if (nuxt.options._prepare) {
        await writeSchema(schema)
      }
    })

    nuxt.hook('nitro:prepare:types', (ctx) => {
      ctx.references.push({ path: resolve(nuxt.options.buildDir, 'schema/nuxt.schema.d.ts') })
    })

    // Resolve schema after all modules initialized
    let schema: Schema
    let declaredAppConfigKeys = new Set<string>()
    nuxt.hook('modules:done', async () => {
      schema = await resolveSchema()
    })

    // Write schema after build to allow further modifications
    nuxt.hooks.hook('build:done', () => writeSchema(schema))

    const layerDirs = getLayerDirectories(nuxt)

    // Watch for schema changes in development mode
    if (nuxt.options.dev) {
      let closed = false
      let pending: Promise<void> = Promise.resolve()
      const onChange = debounce(() => {
        if (closed) { return }
        const run = pending.catch(() => {}).then(async () => {
          if (closed) { return }
          schema = await resolveSchema()
          if (closed) { return }
          await writeSchema(schema)
        })
        pending = run
        return run
      })

      const closeWatcher = async (stop: () => unknown) => {
        closed = true
        onChange.cancel()
        await stop()
        await pending.catch(() => {})
      }

      if (nuxt.options.experimental.watcher === 'parcel') {
        try {
          const { subscribe } = await importModule<typeof import('@parcel/watcher')>('@parcel/watcher', {
            url: [nuxt.options.rootDir, ...nuxt.options.modulesDir].map(dir => directoryToURL(dir)),
          })
          const subscriptions: Array<{ unsubscribe: () => Promise<void> }> = []
          try {
            for (const dirs of layerDirs) {
              subscriptions.push(await subscribe(dirs.root, onChange, {
                ignore: ['!nuxt.schema.*'],
              }))
            }
          } catch (error) {
            await Promise.all(subscriptions.map(s => s.unsubscribe()))
            throw error
          }
          nuxt.hook('close', () => closeWatcher(() => Promise.all(subscriptions.map(s => s.unsubscribe()))))
          return
        } catch {
          configDiagnostics.NUXT_B5009({ installCommand: await getAddDependencyCommand('@parcel/watcher', nuxt.options.rootDir, { dev: true }) })
        }
      }

      const isIgnored = createIsIgnored(nuxt)
      const rootDirs = layerDirs.map(layer => layer.root)
      const SCHEMA_RE = /(?:^|\/)nuxt.schema.\w+$/
      const { watch } = await import('chokidar')
      const watcher = watch(rootDirs, {
        ...nuxt.options.watchers.chokidar,
        depth: 1,
        ignored: [
          (path, stats) => !rootDirs.includes(path) && ((stats && !stats.isFile()) || !SCHEMA_RE.test(path)),
          isIgnored,
          /[\\/]node_modules[\\/]/,
        ],
        ignoreInitial: true,
      })
      watcher.on('all', onChange)
      nuxt.hook('close', () => closeWatcher(() => watcher.close()))
    }

    // --- utils ---

    async function resolveSchema () {
      // Global import
      // @ts-expect-error adding to globalThis for 'auto-import' support within nuxt.config file
      globalThis.defineNuxtSchema = defineNuxtSchema

      // Load schema from layers
      const schemaDefs: SchemaDefinition[] = [nuxt.options.$schema]
      for (const dirs of layerDirs) {
        const filePath = await resolver.resolvePath(join(dirs.root, 'nuxt.schema'))
        if (filePath && existsSync(filePath)) {
          const loaded = await loadSchemaFile(filePath)
          if (loaded) {
            schemaDefs.push(loaded)
          }
        }
      }

      // Allow hooking to extend custom schemas
      await nuxt.hooks.callHook('schema:extend', schemaDefs)

      // Resolve and merge schemas
      const schemas = await Promise.all(
        schemaDefs.map(schemaDef => resolveUntypedSchema(schemaDef)),
      )

      // Merge after normalization
      const schema = defu(...schemas as [Schema, Schema])
      declaredAppConfigKeys = mergeAppConfigJSONSchema(schema, createAppConfigJSONSchema(nuxt.options._appConfigSchemas ?? []))

      // Allow hooking to extend resolved schema
      await nuxt.hooks.callHook('schema:resolved', schema)

      return schema
    }

    async function writeSchema (schema: Schema) {
      await nuxt.hooks.callHook('schema:beforeWrite', schema)
      // Write it to build dir
      await mkdir(resolve(nuxt.options.buildDir, 'schema'), { recursive: true })
      await writeFile(
        resolve(nuxt.options.buildDir, 'schema/nuxt.schema.json'),
        JSON.stringify(schema, null, 2),
        'utf8',
      )
      const _types = generateTypes(withoutAppConfigKeys(schema, declaredAppConfigKeys), {
        addExport: true,
        interfaceName: 'NuxtCustomSchema',
        partial: true,
        allowExtraKeys: false,
      })
      const types =
        _types +
        `
export type CustomAppConfig = Exclude<NuxtCustomSchema['appConfig'], undefined>
type _CustomAppConfig = CustomAppConfig

declare module '@nuxt/schema' {
  interface NuxtConfig extends Omit<NuxtCustomSchema, 'appConfig'> {}
  interface NuxtOptions extends Omit<NuxtCustomSchema, 'appConfig'> {}
  interface CustomAppConfig extends _CustomAppConfig {}
}

declare module 'nuxt/schema' {
  interface NuxtConfig extends Omit<NuxtCustomSchema, 'appConfig'> {}
  interface NuxtOptions extends Omit<NuxtCustomSchema, 'appConfig'> {}
  interface CustomAppConfig extends _CustomAppConfig {}
}
`
      const typesPath = resolve(nuxt.options.buildDir, 'schema/nuxt.schema.d.ts')
      await writeFile(typesPath, types, 'utf8')
      await nuxt.hooks.callHook('schema:written')
    }
  },
})

function renderAppConfigSchemaTypes (nuxt: Nuxt) {
  const node = getRuntimeConfigSchema(nuxt.options.appConfig, nuxt.options._appConfigSchemas, { infer: false })
  const output = runtimeConfigSchemaToType(node, nuxt.options.appConfig)
  const input = runtimeConfigSchemaToType(withoutRequired(node), undefined)
  const augmentation = `{
  interface CustomAppConfig extends SchemaAppConfig {}
  interface AppConfigInput extends SchemaAppConfigInput {}
}`
  return `type SchemaAppConfig = ${output}
type SchemaAppConfigInput = ${input}

declare module 'nuxt/schema' ${augmentation}
declare module '@nuxt/schema' ${augmentation}

export {}
`
}

function withoutRequired (node: RuntimeConfigSchemaNode): RuntimeConfigSchemaNode {
  if (typeof node !== 'object' || 'e' in node) {
    return node
  }
  if ('o' in node) {
    return { o: node.o.map(withoutRequired) }
  }
  if ('a' in node) {
    return { a: withoutRequired(node.a) }
  }
  return { p: Object.fromEntries(Object.entries(node.p).map(([key, child]) => [key, withoutRequired(child)])) }
}

/**
 * Merge the JSON Schemas of the app config values declared with a schema. A schema from
 * `nuxt.config` takes precedence over one from a module, and a schema for a nested value over
 * the schema of the object containing it.
 */
export function createAppConfigJSONSchema (entries: AppConfigSchemaEntry[]): AppConfigJSONSchema {
  const schema: AppConfigJSONSchema = { type: 'object', properties: { appConfig: { type: 'object', properties: {} } } }
  const sorted = [...entries].sort((a, b) => Number(!a.module) - Number(!b.module) || a.path.length - b.path.length)
  for (const entry of sorted) {
    const path = ['appConfig', ...entry.path]
    const json = hoistDefinitions(schema, `#${path.map(key => `/properties/${escapePointer(key)}`).join('')}`, structuredClone(entry.json))
    let parent = schema as unknown as Record<string, unknown>
    for (const key of path.slice(0, -1)) {
      parent = childSchema(parent, key) ?? setProperty(parent, key, { type: 'object', properties: {} })
    }
    const key = path.at(-1)!
    const existing = childSchema(parent, key)
    setProperty(parent, key, existing ? mergeJSONSchema(json, existing) : json)
    const required = new Set(Array.isArray(parent.required) ? parent.required : [])
    if (entry.required) {
      required.add(key)
    } else {
      required.delete(key)
    }
    if (required.size) {
      parent.required = [...required]
    } else {
      delete parent.required
    }
  }
  return schema
}

function escapePointer (key: string) {
  return key.replace(/~/g, '~0').replace(/\//g, '~1')
}

function unescapePointer (segment: string) {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~')
}

function childSchema (parent: Record<string, unknown>, key: string) {
  const properties = isObject(parent.properties) ? parent.properties : undefined
  const child = properties && Object.hasOwn(properties, key) ? properties[key] : undefined
  return isObject(child) ? child : undefined
}

function setProperty (parent: Record<string, unknown>, key: string, value: Record<string, unknown>) {
  const properties = isObject(parent.properties) ? parent.properties : parent.properties = {}
  if (!Object.hasOwn(properties, key)) {
    for (const keyword of STRICT_KEYWORDS) {
      if (parent[keyword] === false) {
        delete parent[keyword]
      }
    }
  }
  setOwn(properties, key, value)
  return value
}

const STRICT_KEYWORDS = ['additionalProperties', 'unevaluatedProperties']

function mergeJSONSchema (first: Record<string, unknown>, second: Record<string, unknown>): Record<string, unknown> {
  if (!isObject(first.properties) || !isObject(second.properties)) {
    return first
  }
  const merged = withMissingKeys(first, second)
  const properties = withMissingKeys(first.properties, second.properties)
  for (const key of Object.keys(first.properties)) {
    const a = first.properties[key]
    const b = Object.hasOwn(second.properties, key) ? second.properties[key] : undefined
    if (isObject(a) && isObject(b)) {
      setOwn(properties, key, mergeJSONSchema(a, b))
    }
  }
  merged.properties = properties
  const firstProperties = first.properties
  const required = new Set([
    ...Array.isArray(first.required) ? first.required : [],
    ...Array.isArray(second.required) ? second.required.filter(key => !Object.hasOwn(firstProperties, key)) : [],
  ])
  if (required.size) {
    merged.required = [...required]
  } else {
    delete merged.required
  }
  for (const keyword of STRICT_KEYWORDS) {
    if (!isDeepStrictEqual(first[keyword], second[keyword])) {
      delete merged[keyword]
    }
  }
  return merged
}

const LOCAL_DEFINITION_RE = /^#\/\$defs\/([^/]+)(\/.*)?$/
const VALUE_KEYWORDS = new Set(['const', 'default', 'enum', 'examples'])
const SCHEMA_MAP_KEYWORDS = new Set(['$defs', 'dependentSchemas', 'patternProperties', 'properties'])

/**
 * Move the `$defs` of `json`, a JSON Schema placed at `location` within `root`, to the root,
 * reusing identical definitions and renaming conflicting ones.
 */
function hoistDefinitions (root: AppConfigJSONSchema, location: string, json: Record<string, unknown>) {
  const { $defs, ...rest } = json
  const definitions = isObject($defs) ? $defs : {}
  const target = root.$defs ||= {}
  const rewrite = (value: unknown, renames: Map<string, string>): unknown => {
    if (Array.isArray(value)) {
      value.forEach(item => rewrite(item, renames))
    } else if (isObject(value)) {
      for (const [keyword, child] of Object.entries(value)) {
        if (keyword === '$ref' && typeof child === 'string' && child.startsWith('#')) {
          const [, segment, path] = child.match(LOCAL_DEFINITION_RE) ?? []
          const renamed = segment ? renames.get(unescapePointer(segment)) : undefined
          value.$ref = renamed ? `#/$defs/${escapePointer(renamed)}${path ?? ''}` : segment ? child : location + child.slice(1)
        } else if (SCHEMA_MAP_KEYWORDS.has(keyword) && isObject(child)) {
          Object.values(child).forEach(item => rewrite(item, renames))
        } else if (!VALUE_KEYWORDS.has(keyword)) {
          rewrite(child, renames)
        }
      }
    }
    return value
  }

  const names = Object.keys(definitions)
  const reused = new Set(names.filter(name => Object.hasOwn(target, name)))
  let renames: Map<string, string>
  let resolved: Record<string, Record<string, unknown>>
  for (;;) {
    renames = new Map()
    const taken = new Set(Object.keys(target))
    for (const name of names) {
      if (reused.has(name) || !taken.has(name)) {
        renames.set(name, name)
        taken.add(name)
      }
    }
    for (const name of names) {
      let id = renames.get(name)
      for (let index = 1; !id; index++) {
        id = taken.has(`${name}_${index}`) ? undefined : `${name}_${index}`
      }
      renames.set(name, id)
      taken.add(id)
    }
    resolved = Object.fromEntries(names.map(name => [name, rewrite(structuredClone(definitions[name]), renames)])) as typeof resolved
    const conflicting = [...reused].filter(name => !isDeepStrictEqual(target[name], resolved[name]))
    if (!conflicting.length) {
      break
    }
    for (const name of conflicting) {
      reused.delete(name)
    }
  }
  rewrite(rest, renames)
  for (const name of names) {
    if (!reused.has(name)) {
      setOwn(target, renames.get(name)!, resolved[name])
    }
  }
  if (!Object.keys(target).length) {
    delete root.$defs
  }
  return rest
}

function withMissingKeys (first: Record<string, unknown>, second: Record<string, unknown>) {
  const result = { ...first }
  for (const key of Object.keys(second)) {
    if (!Object.hasOwn(result, key)) {
      setOwn(result, key, second[key])
    }
  }
  return result
}

function setOwn (target: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

function isObject (value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

interface AppConfigJSONSchema {
  type: 'object'
  properties: { appConfig: Record<string, unknown> }
  $defs?: Record<string, Record<string, unknown>>
}

/**
 * Merge the JSON Schemas of the app config values declared with a schema into `properties.appConfig`
 * of `schema`, replacing the existing schema of each top-level key they declare. Returns those keys.
 */
export function mergeAppConfigJSONSchema (schema: Schema, json: AppConfigJSONSchema): Set<string> {
  const declared = json.properties.appConfig
  const properties = isObject(declared.properties) ? declared.properties : {}
  const keys = new Set(Object.keys(properties))
  if (!keys.size) {
    return keys
  }
  const root = schema as Record<string, unknown>
  root.type = 'object'
  const appConfig = childSchema(root, 'appConfig') ?? setProperty(root, 'appConfig', {})
  appConfig.type = 'object'
  for (const key of keys) {
    setProperty(appConfig, key, properties[key] as Record<string, unknown>)
  }
  const required = new Set([
    ...Array.isArray(appConfig.required) ? appConfig.required.filter(key => !keys.has(key)) : [],
    ...Array.isArray(declared.required) ? declared.required : [],
  ])
  if (required.size) {
    appConfig.required = [...required]
  } else {
    delete appConfig.required
  }
  if (json.$defs) {
    root.$defs = { ...isObject(root.$defs) ? root.$defs : {}, ...json.$defs }
  }
  return keys
}

function withoutAppConfigKeys (schema: Schema, keys: Set<string>): Schema {
  const appConfig = schema.properties?.appConfig
  if (!keys.size || !appConfig?.properties) {
    return schema
  }
  const filtered: Schema = { ...appConfig, properties: Object.fromEntries(Object.entries(appConfig.properties).filter(([key]) => !keys.has(key))) }
  if (Array.isArray(appConfig.required)) {
    filtered.required = appConfig.required.filter(key => !keys.has(key))
  }
  return { ...schema, properties: { ...schema.properties, appConfig: filtered } }
}
