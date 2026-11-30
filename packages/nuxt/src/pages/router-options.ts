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
const BUILD_TIME_ROUTER_OPTIONS = ['sensitive', 'caseSensitive', 'trailingSlash']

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
    if (keys?.has('strict')) {
      throw pageDiagnostics.NUXT_B4037({ file: linkToAlias(file.path, nuxt) }, { method: 'error' })
    }
  }

  const configRouterOptions = genObjectFromRawEntries(Object.entries(nuxt.options.router.options)
    .filter(([key]) => key !== 'sensitive' && key !== 'strict')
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
    'export default {',
    '...configRouterOptions,',
    ...routerOptionsFiles.map((_, index) => `...routerOptions${index},`),
    `strict: ${!!nuxt.options.router.options.strict},`,
    `sensitive: ${!!nuxt.options.router.options.caseSensitive},`,
    '}',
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

/** The first `router.options` file that may modify `routes`, or set any of `keys`. */
export async function findRoutesModifyingRouterOptions (nuxt: Nuxt, builtInRouterOptions: string, keys: string[] = []) {
  for (const file of await resolveRouterOptions(nuxt, builtInRouterOptions)) {
    if (file.optional) { continue }
    const code = await readFile(file.path, 'utf-8').catch(() => undefined)
    if (code === undefined || routerOptionsMayModifyRoutes(code, file.path)) {
      return file
    }
    if (keys.length) {
      const fileKeys = getRouterOptionsKeys(code, file.path)
      if (keys.some(key => fileKeys?.has(key))) { return file }
    }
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
 * Statically determine whether a `router.options` file may modify `routes`.
 * Returns `true` (conservatively) when the default export is not a plain object
 * literal, contains spreads or computed keys, or defines a `routes` property.
 */
export function routerOptionsMayModifyRoutes (code: string, filename: string): boolean {
  const keys = getRouterOptionsKeys(code, filename)
  return !keys || keys.has('routes')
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
