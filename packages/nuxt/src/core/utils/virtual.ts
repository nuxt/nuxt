import type { Nuxt } from '@nuxt/schema'
import { isWithinDir } from '@nuxt/kit/internal'
import { relative, resolve } from 'pathe'

const PREFIX = 'virtual:nuxt:'
const PREFIX_RE = /^\0?\/?virtual:nuxt:/
const BUILD_PREFIX = '#build/'
const QUERY_RE = /\?.*$/

// encode the vfs key as a path relative to `rootDir` so that the same Nuxt
// source produces byte-identical output across machines. Keys in the build
// directory are encoded relative to it, since its name is configuration rather
// than source. A root-relative path that starts with the build prefix is marked
// as relative so it cannot be read as a key in the build directory
export function toVirtualId (absolutePath: string, nuxt: Nuxt): string {
  const inBuildDir = isWithinDir(absolutePath, nuxt.options.buildDir)
  const path = inBuildDir
    ? BUILD_PREFIX + relative(nuxt.options.buildDir, absolutePath)
    : relative(nuxt.options.rootDir, absolutePath)
  return PREFIX + encodeURIComponent(!inBuildDir && path.startsWith(BUILD_PREFIX) ? './' + path : path)
}

export function fromVirtualId (id: string, nuxt: Nuxt): string {
  const search = id.match(QUERY_RE)?.[0] || ''
  const relativePath = decodeURIComponent(id.replace(QUERY_RE, '').replace(PREFIX_RE, ''))
  return (relativePath.startsWith(BUILD_PREFIX)
    ? resolve(nuxt.options.buildDir, relativePath.slice(BUILD_PREFIX.length))
    : resolve(nuxt.options.rootDir, relativePath)) + search
}
