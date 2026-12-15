import { readFileSync } from 'node:fs'
import { getAddDependencyCommand } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { resolveModulePath } from 'exsolve'
import { withTrailingSlash } from 'ufo'
import { isValidRange, satisfies } from 'verkit'
import type { Nuxt } from 'nuxt/schema'

import pkg from '../../package.json' with { type: 'json' }

type RuntimeName = 'vue' | 'vue-router' | 'nitro' | 'nitropack'

export async function checkPeerVersion (nuxt: Nuxt, name: RuntimeName) {
  const range = declaredRange(nuxt, name)
  if (!range || !isValidRange(range)) { return }
  const path = resolveModulePath(`${name}/package.json`, { from: withTrailingSlash(nuxt.options.appDir), try: true })
  const version: string | undefined = path && JSON.parse(readFileSync(path, 'utf8')).version
  if (!version || satisfies(version, range, { includePrerelease: true })) { return }
  buildDiagnostics.NUXT_B1023({ name, version, range, installCommand: await getAddDependencyCommand(name, nuxt.options.rootDir) })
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
