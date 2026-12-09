import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'pathe'
import type { NuxtOptions } from '@nuxt/schema'

/**
 * The packages a project installs to choose the Nitro major it builds with, the server builder
 * each one selects, and whether Nuxt ships that builder itself. `nitro` comes first, so a
 * project with both installed builds with Nitro v3.
 */
const NITRO_RUNTIMES = [
  { name: 'nitro', builder: '@nuxt/nitro-server', shipped: true },
  { name: 'nitropack', builder: '@nuxt/nitropack-server', shipped: false },
] as const

export type NitroRuntime = typeof NITRO_RUNTIMES[number]['name']
export type NitroRuntimeEntry = typeof NITRO_RUNTIMES[number]

/** The Nitro runtime each first-party server builder needs. */
const RUNTIME_DEMANDED_BY_BUILDER = {
  '@nuxt/nitro-server': 'nitro',
  '@nuxt/nitropack-server': 'nitropack',
} as const satisfies Record<NuxtOptions['server']['builder'] & string, NitroRuntime>

const PACKAGE_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const

/** The packages a `package.json` in `dir` declares, or an empty set when there is none. */
function declaredPackages (dir: string): Set<string> {
  const declared = new Set<string>()
  try {
    const pkg: Record<string, Record<string, string> | undefined> = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    for (const field of PACKAGE_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        declared.add(name)
      }
    }
  } catch {
    // a directory without a package.json declares nothing
  }
  return declared
}

function isPackageResolvable (name: string, dir: string): boolean {
  let current = dir
  while (true) {
    if (existsSync(join(current, 'node_modules', name, 'package.json'))) {
      return true
    }
    const parent = dirname(current)
    if (parent === current) {
      return false
    }
    current = parent
  }
}

/**
 * The Nitro runtime the project installs, or `undefined` when it installs neither.
 *
 * A runtime counts as installed only when the project, or the workspace root it belongs to,
 * declares it in `package.json` and it resolves from there. A package hoisted out of a
 * module's own dependencies by npm, yarn or pnpm `shamefully-hoist` resolves without being
 * declared, so it does not count.
 */
export function resolveInstalledNitroRuntime (paths: { rootDir: string, workspaceDir: string }): NitroRuntime | undefined {
  const dirs = [...new Set([paths.rootDir, paths.workspaceDir])]
  return NITRO_RUNTIMES.find(({ name }) => dirs.some(dir => declaredPackages(dir).has(name) && isPackageResolvable(name, dir)))?.name
}

/**
 * The server builder a project that does not configure one builds with: the one of whichever
 * Nitro major is installed, and Nitro v3 when neither is.
 */
export function resolveDefaultServerBuilder (paths: { rootDir: string, workspaceDir: string }): (typeof NITRO_RUNTIMES)[number]['builder'] {
  const runtime = resolveInstalledNitroRuntime(paths)
  return NITRO_RUNTIMES.find(({ name }) => name === runtime)?.builder ?? NITRO_RUNTIMES[0].builder
}

/** The Nitro runtime and server builder the given `server.builder` needs, if Nuxt knows it. */
export function getNitroRuntime (builder: NuxtOptions['server']['builder']): NitroRuntimeEntry | undefined {
  const name = typeof builder === 'string' ? RUNTIME_DEMANDED_BY_BUILDER[builder as keyof typeof RUNTIME_DEMANDED_BY_BUILDER] : undefined
  return NITRO_RUNTIMES.find(runtime => runtime.name === name)
}

/** The other Nitro major, which a project can install instead. */
export function getOtherNitroRuntime (runtime: NitroRuntimeEntry): NitroRuntimeEntry {
  return NITRO_RUNTIMES.find(entry => entry.name !== runtime.name)!
}
