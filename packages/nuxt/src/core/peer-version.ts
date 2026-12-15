import { readFileSync } from 'node:fs'
import { getAddDependencyCommand } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { resolveModulePath } from 'exsolve'
import { withTrailingSlash } from 'ufo'
import { isValidRange, satisfies } from 'verkit'
import type { Nuxt } from 'nuxt/schema'

import pkg from '../../package.json' with { type: 'json' }

type RuntimeName = 'vue' | 'vue-router' | 'nitro' | 'nitropack'

export interface ResolvedPeerVersion {
  /** The version Nuxt resolves for the runtime, when it resolves one. */
  version?: string
  /** The range Nuxt compares it against, when it declares a comparable one. */
  range?: string
  /** Whether Nuxt resolves the runtime at a version inside `range`. */
  compatible: boolean
}

/** Report `NUXT_B1023` when the runtime Nuxt loads is outside the range it declares. */
export async function checkPeerVersion (nuxt: Nuxt, name: RuntimeName): Promise<ResolvedPeerVersion> {
  const range = declaredRange(nuxt, name)
  const path = resolveModulePath(`${name}/package.json`, { from: withTrailingSlash(nuxt.options.appDir), try: true })
  const version: string | undefined = path && JSON.parse(readFileSync(path, 'utf8')).version
  // the workspace keeps catalog specifiers, which no version can be compared against
  if (!range || !isValidRange(range)) { return { version, compatible: !!version } }
  const peer: ResolvedPeerVersion = { version, range, compatible: !!version && satisfies(version, range, { includePrerelease: true }) }
  if (!peer.version || peer.compatible) { return peer }
  buildDiagnostics.NUXT_B1023({ name, version: peer.version, range, installCommand: await getAddDependencyCommand(name, nuxt.options.rootDir) })
  return peer
}

function declaredRange (nuxt: Nuxt, name: RuntimeName): string | undefined {
  // `nitro` publishes `3.0.<date>-rc` prereleases, which no semver range can track, so the version
  // `nuxt` builds against is what a project's nitro is checked against.
  const bundled = name === 'nitro' ? pkg.devDependencies.nitro : pkg.peerDependencies[name]
  if (bundled && isValidRange(bundled)) { return bundled }
  // the copy bundled at build time keeps the workspace's catalog specifiers, and only the published
  // manifest resolves them
  const path = resolveModulePath('nuxt/package.json', { from: withTrailingSlash(nuxt.options.appDir), try: true })
  const installed: { peerDependencies?: Record<string, string>, devDependencies?: Record<string, string> } | undefined = path && JSON.parse(readFileSync(path, 'utf8'))
  return name === 'nitro' ? installed?.devDependencies?.nitro : installed?.peerDependencies?.[name]
}
