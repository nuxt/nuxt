import { defu } from 'defu'
import type { ModuleDefinition, ModuleOptions, ModuleSetupReturn, Nuxt, NuxtModule, NuxtOptions, ResolvedModuleOptions } from '@nuxt/schema'
import { tryUseNuxt, useNuxt } from '../context.ts'
import { checkNuxtCompatibility } from '../compatibility.ts'
import { kitDiagnostics } from '../diagnostics/kit-api.ts'
import { applyDefaults } from '../loader/apply-defaults.ts'

type Awaitable<T> = T | Promise<T>

// `@nuxt/schema` 3 and 4 do not export `StandardSchema`, `InferInput` or `InferOutput`.
interface ModuleSchemaIssue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}

type ModuleSchemaResult = { readonly value: unknown, readonly issues?: undefined } | { readonly issues: ReadonlyArray<ModuleSchemaIssue> }

interface ModuleSchema {
  readonly '~standard': {
    readonly validate: (value: unknown) => ModuleSchemaResult | Promise<ModuleSchemaResult>
    readonly types?: { readonly input: ModuleOptions, readonly output: ModuleOptions } | undefined
  }
}

type UntypedModuleSchema = Record<string, any> & { readonly '~standard'?: never }

type StandardModuleSchema<TSchema> = TSchema extends ModuleSchema ? TSchema : never

type ModuleSchemaTypes<TSchema extends ModuleSchema> = [NonNullable<TSchema['~standard']['types']>] extends [never] ? { input: ModuleOptions, output: ModuleOptions } : NonNullable<TSchema['~standard']['types']>
type ModuleSchemaInput<TSchema extends ModuleSchema> = ModuleSchemaTypes<TSchema>['input']
type ModuleSchemaOutput<TSchema extends ModuleSchema> = ModuleSchemaTypes<TSchema>['output']

type ModuleInput<TOptions, TSchema extends ModuleSchema> = [TSchema] extends [never] ? Partial<TOptions> : Partial<ModuleSchemaInput<TSchema>>
type ModuleOutput<TOptions, TSchema extends ModuleSchema> = [TSchema] extends [never] ? TOptions : ModuleSchemaOutput<TSchema>

// Without `.with()`, the defaults type argument of `NuxtModule` is unused, so it carries the schema input type for the generated `modules.d.ts`.
type ModuleSchemaDefaults<TSchema extends ModuleSchema> = Partial<ModuleSchemaOutput<TSchema>> & { '~input': Partial<ModuleSchemaInput<TSchema>> }

interface NuxtModuleDefinition<TOptions extends ModuleOptions, TSchema extends ModuleSchema | UntypedModuleSchema> extends Omit<ModuleDefinition<TOptions, Partial<TOptions>, false>, 'defaults' | 'schema' | 'onUpgrade' | 'setup'> {
  schema?: TSchema
  defaults?: ModuleInput<TOptions, StandardModuleSchema<TSchema>> | ((nuxt: Nuxt) => Awaitable<ModuleInput<TOptions, StandardModuleSchema<TSchema>>>)
  onUpgrade?: (nuxt: Nuxt, options: ModuleOutput<TOptions, StandardModuleSchema<TSchema>>, previousVersion: string) => Awaitable<void>
  setup?: (this: void, resolvedOptions: ModuleOutput<TOptions, StandardModuleSchema<TSchema>>, nuxt: Nuxt) => ModuleSetupReturn
}

/**
 * Define a Nuxt module, automatically merging defaults with user provided options, installing
 * any hooks that are provided, and calling an optional setup function for full control.
 *
 * With a [Standard Schema](https://standardschema.dev) in `schema`, the merged options are validated
 * against it, and `setup` receives its output.
 */
export function defineNuxtModule<TOptions extends ModuleOptions, TSchema extends ModuleSchema | UntypedModuleSchema = UntypedModuleSchema> (
  definition: NuxtModuleDefinition<TOptions, TSchema> | ([StandardModuleSchema<TSchema>] extends [never] ? NuxtModule<TOptions, Partial<TOptions>, false> : never),
): [StandardModuleSchema<TSchema>] extends [never]
  ? NuxtModule<TOptions, TOptions, false>
  : NuxtModule<ModuleSchemaOutput<StandardModuleSchema<TSchema>>, ModuleSchemaDefaults<StandardModuleSchema<TSchema>>, false>

export function defineNuxtModule<TOptions extends ModuleOptions> (): {
  with: <TOptionsDefaults extends Partial<TOptions>> (
    definition: ModuleDefinition<TOptions, TOptionsDefaults, true> | NuxtModule<TOptions, TOptionsDefaults, true>,
  ) => NuxtModule<TOptions, TOptionsDefaults, true>
}

export function defineNuxtModule<TOptions extends ModuleOptions> (
  definition?: NuxtModuleDefinition<TOptions, ModuleSchema> | NuxtModule<TOptions, Partial<TOptions>, false>,
) {
  if (definition) {
    return _defineNuxtModule(definition as ModuleDefinition<TOptions, Partial<TOptions>, false>)
  }

  return {
    with: <TOptionsDefaults extends Partial<TOptions>>(
      definition: ModuleDefinition<TOptions, TOptionsDefaults, true> | NuxtModule<TOptions, TOptionsDefaults, true>,
    ) => _defineNuxtModule(definition),
  }
}

function _defineNuxtModule<
  TOptions extends ModuleOptions,
  TOptionsDefaults extends Partial<TOptions>,
  TWith extends boolean,
> (
  definition: ModuleDefinition<TOptions, TOptionsDefaults, TWith> | NuxtModule<TOptions, TOptionsDefaults, TWith>,
): NuxtModule<TOptions, TOptionsDefaults, TWith> {
  if (typeof definition === 'function') {
    return _defineNuxtModule<TOptions, TOptionsDefaults, TWith>({ setup: definition })
  }

  const module: ModuleDefinition<TOptions, TOptionsDefaults, TWith> & Required<Pick<ModuleDefinition<TOptions, TOptionsDefaults, TWith>, 'meta'>> = defu(definition, { meta: {} })

  module.meta.configKey ||= module.meta.name

  let warnedLegacySchema = false

  // Resolves module options from inline options, [configKey] in nuxt.config, defaults and schema
  async function getOptions (inlineOptions?: Partial<TOptions>, nuxt: Nuxt = useNuxt()): Promise<
    TWith extends true
      ? ResolvedModuleOptions<TOptions, TOptionsDefaults>
      : TOptions
  > {
    const nuxtConfigOptionsKey = module.meta.configKey || module.meta.name

    const nuxtConfigOptions: Partial<TOptions> = nuxtConfigOptionsKey && nuxtConfigOptionsKey in nuxt.options ? nuxt.options[nuxtConfigOptionsKey as keyof NuxtOptions] as Partial<TOptions> : {}

    const optionsDefaults: TOptionsDefaults =
      module.defaults instanceof Function
        ? await module.defaults(nuxt)
        : module.defaults ?? {} as TOptionsDefaults

    let options = defu(inlineOptions, nuxtConfigOptions, optionsDefaults)

    if (isStandardSchema(module.schema)) {
      const result = await module.schema['~standard'].validate(options)
      if (result.issues) {
        throw kitDiagnostics.NUXT_B8026({
          name: module.meta.name || nuxtConfigOptionsKey || 'module',
          configKey: nuxtConfigOptionsKey,
          issues: result.issues.map(formatIssue).join('\n  - '),
        }, { method: 'error' })
      }
      options = result.value as typeof options
    } else if (module.schema) {
      if (!warnedLegacySchema && (nuxt.options.future?.compatibilityVersion ?? 4) >= 5) {
        warnedLegacySchema = true
        kitDiagnostics.NUXT_B8027({ name: module.meta.name || nuxtConfigOptionsKey || 'module' })
      }
      options = await applyDefaults(module.schema as Record<string, any>, options) as any
    }

    // @ts-expect-error ignore type mismatch when calling `defineNuxtModule` without `.with()`
    return Promise.resolve(options)
  }

  function getModuleDependencies (nuxt: Nuxt = useNuxt()) {
    if (typeof module.moduleDependencies === 'function') {
      return module.moduleDependencies(nuxt)
    }
    return module.moduleDependencies
  }

  // Module format is always a simple function
  async function normalizedModule (inlineOptions: Partial<TOptions>, nuxt = tryUseNuxt()!): Promise<ModuleSetupReturn> {
    if (!nuxt) {
      throw kitDiagnostics.NUXT_B8012({ name: module.meta.name || 'module' }, { method: 'error' })
    }

    const uniqueKey = module.meta.name || module.meta.configKey
    if (uniqueKey) {
      nuxt.options._requiredModules ||= {}
      if (nuxt.options._requiredModules[uniqueKey]) {
        return false
      }
      nuxt.options._requiredModules[uniqueKey] = true
    }

    if (module.meta.compatibility) {
      const issues = await checkNuxtCompatibility(module.meta.compatibility, nuxt)
      if (issues.length) {
        const errorMessage = `Module \`${module.meta.name}\` is disabled due to incompatibility issues:\n${issues.toString()}`
        if (nuxt.options.experimental.enforceModuleCompatibility) {
          const error = new Error(errorMessage)
          error.name = 'ModuleCompatibilityError'
          throw error
        }
        kitDiagnostics.NUXT_B8013({ message: errorMessage })
        return
      }
    }

    const _options = await getOptions(inlineOptions, nuxt)

    if (module.hooks) {
      nuxt.hooks.addHooks(module.hooks)
    }

    const moduleName = uniqueKey || module.meta.name || '<no name>'
    nuxt._perf?.startPhase(`module:${moduleName}`)
    let res: ModuleSetupReturn
    try {
      res = await module.setup?.call(null as any, _options, nuxt) ?? {}
    } finally {
      nuxt._perf?.endPhase(`module:${moduleName}`)
    }

    if (res === false) { return false }

    return res
  }

  // Define getters for options and meta
  normalizedModule.getMeta = () => Promise.resolve(module.meta)
  normalizedModule.getOptions = getOptions
  normalizedModule.getModuleDependencies = getModuleDependencies

  normalizedModule.onInstall = module.onInstall
  if (module.onUpgrade) {
    const onUpgrade = module.onUpgrade
    normalizedModule.onUpgrade = async (nuxt: Nuxt, inlineOptions: Partial<TOptions>, previousVersion: string) => onUpgrade(nuxt, await getOptions(inlineOptions, nuxt) as TOptions, previousVersion)
  }

  return normalizedModule as NuxtModule<TOptions, TOptionsDefaults, TWith>
}

function isStandardSchema (value: unknown): value is ModuleSchema {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && '~standard' in value
}

function formatIssue (issue: ModuleSchemaIssue): string {
  const path = issue.path?.map(segment => String(typeof segment === 'object' ? segment.key : segment)).join('.')
  return path ? `\`${path}\`: ${issue.message}` : issue.message
}
