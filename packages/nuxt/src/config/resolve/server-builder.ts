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

const PACKAGE_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const

function declaredPackages (dir: string): Set<string> {
  const declared = new Set<string>()
  let pkg: Record<string, Record<string, string> | undefined>
  try {
    pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  } catch {
    return declared
  }
  for (const field of PACKAGE_FIELDS) {
    for (const name of Object.keys(pkg[field] ?? {})) {
      declared.add(name)
    }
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

/** The nearest directory at or above `dir` holding a `package.json`, which owns it. */
function owningPackageDir (dir: string): string | undefined {
  let current = dir
  while (true) {
    if (existsSync(join(current, 'package.json'))) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) {
      return
    }
    current = parent
  }
}

/**
 * The Nitro runtime the project installs, or `undefined` when it installs neither.
 *
 * A runtime counts as installed only when the project, the package holding `rootDir`, or the
 * workspace root the project belongs to declares it in `package.json` and it resolves from
 * there. A package hoisted out of a module's own dependencies by npm, yarn or pnpm
 * `shamefully-hoist` resolves without being declared, so it does not count.
 */
export function resolveInstalledNitroRuntime (paths: { rootDir: string, workspaceDir: string }): NitroRuntime | undefined {
  const dirs = [...new Set([paths.rootDir, owningPackageDir(paths.rootDir), paths.workspaceDir].filter(dir => dir !== undefined))]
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

/** The Nitro runtime and server builder the given `server.builder` needs. */
export function getNitroRuntime (builder: NuxtOptions['server']['builder']): NitroRuntimeEntry | undefined {
  return typeof builder === 'string' ? NITRO_RUNTIMES.find(runtime => runtime.builder === builder) : undefined
}

/** The other Nitro major, which a project can install instead. */
export function getOtherNitroRuntime (runtime: NitroRuntimeEntry): NitroRuntimeEntry {
  return NITRO_RUNTIMES.find(entry => entry.name !== runtime.name)!
}
