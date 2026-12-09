import { readFileSync } from 'node:fs'
import { getAddDependencyCommand } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { resolveModulePath } from 'exsolve'
import { withTrailingSlash } from 'ufo'
import { isValidRange, satisfies } from 'verkit'
import type { Nuxt } from 'nuxt/schema'

import pkg from '../../package.json' with { type: 'json' }

/** The optional peers a project installs, rather than a runtime Nuxt ships with. */
const BUILD_TIME_PEERS = new Set<string>(['nitro', 'nitropack'])

export async function checkPeerVersion (nuxt: Nuxt, name: 'vue' | 'vue-router' | 'nitro' | 'nitropack') {
  const range = pkg.peerDependencies[name]
  // a workspace keeps the catalog specifier the release replaces with a range
  if (!isValidRange(range)) { return }
  const path = resolveModulePath(`${name}/package.json`, { from: withTrailingSlash(nuxt.options.appDir), try: true })
  const version: string | undefined = path && JSON.parse(readFileSync(path, 'utf8')).version
  if (!version || satisfies(version, range, { includePrerelease: true })) { return }
  buildDiagnostics.NUXT_B1023({ name, version, range, installCommand: await getAddDependencyCommand(name, nuxt.options.rootDir, { dev: BUILD_TIME_PEERS.has(name) }) })
}
