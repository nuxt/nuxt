import { readFile } from 'node:fs/promises'
import { resolve } from 'pathe'
import { findPath } from '@nuxt/kit'
import { pageDiagnostics } from '@nuxt/kit/internal'
import { genImport, genObjectFromRawEntries, genString } from 'knitwork'
import { parseAndWalk } from 'oxc-walker'

import { linkToAlias } from '../utils.ts'
import { unwrapStaticExpression } from '../core/utils/parse-utils.ts'
import type { Nuxt } from 'nuxt/schema'

/** Router options that are compiled into the routes, so a `router.options` file cannot set them. */
const BUILD_TIME_ROUTER_OPTIONS = ['caseSensitive', 'trailingSlash', 'resolver', 'legacyRouteNames']

/** Contents of `#build/router.options.mjs`, merging `router.options` config with every `router.options` file. */
export async function genRouterOptions (nuxt: Nuxt, builtInRouterOptions: string) {
  const routerOptionsFiles = await resolveRouterOptions(nuxt, builtInRouterOptions)
  for (const file of routerOptionsFiles) {
    if (file.path === builtInRouterOptions) { continue }
    const code = await readFile(file.path, 'utf-8').catch(() => undefined)
    const keys = code === undefined ? undefined : getRouterOptionsKeys(code, file.path)
    const key = BUILD_TIME_ROUTER_OPTIONS.find(key => keys?.has(key))
    if (key) {
      throw pageDiagnostics.NUXT_B4023({ file: linkToAlias(file.path, nuxt), key }, { method: 'error' })
    }
  }

  // the router takes the resolver itself in its `resolver` option, and route names are only used at build time
  const configRouterOptions = genObjectFromRawEntries(Object.entries(nuxt.options.router.options)
    .filter(([key]) => key !== 'resolver' && key !== 'legacyRouteNames' && key !== 'scrollRestoration')
    .map(([key, value]) => [key, genString(value as string)]))

  const hashModes: string[] = []
  for (let index = 0; index < routerOptionsFiles.length; index++) {
    if (routerOptionsFiles[index]!.path !== builtInRouterOptions) {
      hashModes.unshift(`routerOptions${index}.hashMode`)
    }
  }

  return [
    ...routerOptionsFiles.map((file, index) => genImport(file.path, `routerOptions${index}`)),
    `const configRouterOptions = ${configRouterOptions}`,
    `export const hashMode = ${[...hashModes, nuxt.options.router.options.hashMode].join(' ?? ')}`,
    'const routerOptions = {',
    '...configRouterOptions,',
    ...routerOptionsFiles.map((_, index) => `...routerOptions${index},`),
    '}',
    // a literal `false` removes the plugin from the bundle. A custom `scrollBehavior` (deprecated) replaces it.
    `export const scrollRestoration = ${nuxt.options.router.options.scrollRestoration === false ? 'false' : 'routerOptions.scrollRestoration !== false && !routerOptions.scrollBehavior'}`,
    'export default routerOptions',
  ].join('\n')
}

/** The `router.options` files of every layer, after the built-in defaults and as extended by `pages:routerOptions`. */
export async function resolveRouterOptions (nuxt: Nuxt, builtInRouterOptions: string) {
  const context = {
    files: [] as Array<{ path: string, optional?: boolean }>,
  }

  for (const layer of nuxt.options._layers) {
    const path = await findPath(resolve(layer.config.srcDir, layer.config.dir?.app || 'app', 'router.options'))
    if (path) { context.files.unshift({ path }) }
  }

  context.files.unshift({ path: builtInRouterOptions, optional: true })

  await nuxt.callHook('pages:routerOptions', context)
  return context.files
}

/** The first `router.options` file that sets any of `keys`, or that cannot be analysed. */
export async function findRouterOptionsSetting (nuxt: Nuxt, builtInRouterOptions: string, keys: string[]) {
  for (const file of await resolveRouterOptions(nuxt, builtInRouterOptions)) {
    if (file.optional) { continue }
    const code = await readFile(file.path, 'utf-8').catch(() => undefined)
    const fileKeys = code === undefined ? undefined : getRouterOptionsKeys(code, file.path)
    if (!fileKeys || keys.some(key => fileKeys.has(key))) { return file }
  }
}

/** The first `router.options` file that sets any of `keys`, with the keys it sets. Files that cannot be analysed are skipped. */
export async function findUnsupportedRouterOptions (nuxt: Nuxt, builtInRouterOptions: string, keys: string[]): Promise<{ file: string, keys: string[] } | undefined> {
  for (const file of await resolveRouterOptions(nuxt, builtInRouterOptions)) {
    if (file.optional) { continue }
    const code = await readFile(file.path, 'utf-8').catch(() => undefined)
    const fileKeys = code === undefined ? undefined : getRouterOptionsKeys(code, file.path)
    const unsupported = keys.filter(key => fileKeys?.has(key))
    if (unsupported.length) { return { file: file.path, keys: unsupported } }
  }
}

/**
 * The keys of the object literal a `router.options` file exports by default, or `undefined`
 * when the export cannot be analysed or contains spreads or computed keys.
 */
export function getRouterOptionsKeys (code: string, filename: string): Set<string> | undefined {
  let keys: Set<string> | undefined
  try {
    parseAndWalk(code, filename, (node) => {
      if (node.type !== 'ExportDefaultDeclaration') { return }
      const declaration = unwrapStaticExpression(node.declaration)
      if (declaration?.type !== 'ObjectExpression') { return }
      const names = new Set<string>()
      for (const property of declaration.properties) {
        if (property.type === 'SpreadElement') { return }
        const key = property.key
        const name = key.type === 'Identifier' && !property.computed ? key.name : key.type === 'Literal' ? String(key.value) : undefined
        if (name === undefined) { return }
        names.add(name)
      }
      keys = names
    })
  } catch {
    return undefined
  }
  return keys
}
