import { readFileSync } from 'node:fs'
import { join } from 'pathe'
import type { NuxtConfig, NuxtOptions } from '@nuxt/schema'

import { withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'
import { resolveApp } from './app.ts'
import { resolveBuilders } from './builders.ts'
import { resolveCore } from './core.ts'
import { resolveEnv } from './env.ts'
import { resolveCompatibilityVersion, resolveExperimental } from './experimental.ts'
import { resolveNitro } from './nitro.ts'
import { resolveLayerDirs, resolvePaths } from './paths.ts'
import type { LayerDirOptions } from './paths.ts'

type InternalKeys =
  | '_majorVersion' | '_nitroMajor' | '_prepare' | '_requiredModules' | '_nuxtConfigFiles' | 'appDir'
  | '_installedModules' | '_modules' | '_noScriptsPageSources' | '_payloadRouteRuleKeys' | '_dynamicPayloadRouteRuleKeys' | '_serverTemplates' | '_spaOnlyPageSources'

/** Options that keep the value they were configured with. */
type UnresolvedKeys = 'extends' | 'theme' | 'telemetry' | 'pages' | 'compatibilityDate' | 'hooks' | 'ignoreOptions'

/** Options set by `loadNuxtConfig` or by the internal modules. */
type LaterKeys = '$schema' | '_loadOptions' | '_nuxtConfigFile' | '_layers' | '_runtimeConfigSchemas' | '_appConfigSchemas'

/** Options 4.x resolves to `undefined`, and which `nuxt.options` therefore always carries. */
const UNSET_KEYS = ['extends', 'theme', 'telemetry', 'pages', 'compatibilityDate', 'hooks', 'ignoreOptions', '_loadOptions', '_nuxtConfigFile'] as const

function readPackageJson (path: string): Record<string, Record<string, string> | undefined> | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** The nitro majors a `package.json` declares a dependency on. */
function readDeclaredNitroMajors (dir: string): { nitro: boolean, nitropack: boolean } {
  const pkg = readPackageJson(join(dir, 'package.json'))
  const declares = (name: string) => !!(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name])
  return { nitro: declares('nitro'), nitropack: declares('nitropack') }
}

/**
 * The nitro major a project builds with: `nitro` when the project declares it, or when the
 * workspace root declares it and not `nitropack`.
 */
function detectNitroMajor (rootDir: string, workspaceDir: string): 2 | 3 | undefined {
  const project = readDeclaredNitroMajors(rootDir)
  if (project.nitro) { return 3 }
  if (project.nitropack) { return 2 }
  if (workspaceDir === rootDir) { return }
  const workspace = readDeclaredNitroMajors(workspaceDir)
  if (workspace.nitro !== workspace.nitropack) {
    return workspace.nitro ? 3 : 2
  }
}

const NITRO_MAJOR_BY_SERVER_BUILDER: Record<string, 2 | 3> = {
  '@nuxt/nitropack-server': 2,
  '@nuxt/nitro-v3-server': 3,
}

function resolveNitroMajor (input: RawConfig, resolved: Pick<NuxtOptions, 'rootDir' | 'workspaceDir' | 'server'>): 2 | 3 {
  const builder = resolved.server?.builder
  if (typeof builder === 'string' && Object.hasOwn(NITRO_MAJOR_BY_SERVER_BUILDER, builder)) {
    return NITRO_MAJOR_BY_SERVER_BUILDER[builder]!
  }
  if (input._nitroMajor === 2 || input._nitroMajor === 3) {
    return input._nitroMajor
  }
  return detectNitroMajor(resolved.rootDir, resolved.workspaceDir) ?? 2
}

function resolveInternal (input: RawConfig, resolved: Pick<NuxtOptions, 'rootDir' | 'workspaceDir' | 'server'>): RawConfig & Pick<NuxtOptions, InternalKeys> {
  return {
    ...withDefaults(input, {
      _majorVersion: 4,
      _legacyGenerate: false,
      _start: false,
      _build: false,
      _generate: false,
      _prepare: false,
      _cli: false,
      _requiredModules: {},
      _nuxtConfigFiles: [],
      appDir: '',
      _installedModules: [],
      _modules: [],
      _noScriptsPageSources: [],
      _payloadRouteRuleKeys: [],
      _dynamicPayloadRouteRuleKeys: [],
      _serverTemplates: {},
      _spaOnlyPageSources: [],
      generate: {
        routes: [],
        exclude: [],
      },
    }),
    _nitroMajor: resolveNitroMajor(input, resolved),
  }
}

/**
 * Resolve a merged `nuxt.config` into `nuxt.options`. The config is not modified, and keys that
 * Nuxt does not define are copied as they are.
 * @internal
 */
export function resolveNuxtOptions (config: NuxtConfig): NuxtOptions {
  const input = config as RawConfig
  const { sharedDir, ...paths } = resolvePaths(input)
  const compatibilityVersion = resolveCompatibilityVersion(input)
  const env = resolveEnv(input)
  const core = resolveCore(input, { ...paths, ...env, sharedDir, compatibilityVersion })
  const internal = resolveInternal(input, { ...paths, server: core.server })
  const { nitroAutoImports, ...experimental } = resolveExperimental(input, { ...env, ...core, ...paths, compatibilityVersion })
  const app = resolveApp(input, { ...paths, ...env, compatibilityVersion })
  const nitro = resolveNitro(input, { runtimeConfig: app.runtimeConfig, _nitroMajor: internal._nitroMajor, compatibilityVersion, nitroAutoImports, server: core.server })
  const builders = resolveBuilders(input, { ...paths, ...env, ...core, ...experimental, ...app, compatibilityVersion })

  const options: Omit<NuxtOptions, UnresolvedKeys | LaterKeys> = {
    ...internal,
    ...paths,
    ...env,
    ...core,
    ...experimental,
    ...app,
    ...nitro,
    ...builders,
  }
  for (const key of UNSET_KEYS) {
    if (!(key in options)) {
      (options as Record<string, unknown>)[key] = undefined
    }
  }
  return options as NuxtOptions
}

/**
 * Resolve the directories of a layer's config, leaving its other keys as they are.
 * @internal
 */
export function resolveLayerOptions<T extends NuxtConfig> (config: T): T & LayerDirOptions {
  const { sharedDir: _sharedDir, ...dirs } = resolveLayerDirs(config as RawConfig)
  return { ...config, ...dirs }
}
