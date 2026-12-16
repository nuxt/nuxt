import type { Nuxt } from '@nuxt/schema'
import { createIsIgnored } from '../ignore.ts'

const DTS_EXT_RE = /\.d\.([cm]?ts)$/

/**
 * Whether an auto-import scan should skip `file`. Type declarations are in the default `ignore`
 * patterns, but unimport only reads their type exports, so they are matched as the file they declare.
 */
export function createIsScanIgnored (nuxt: Nuxt): (file: string) => boolean {
  const isIgnored = createIsIgnored(nuxt)
  return file => isIgnored(file.replace(DTS_EXT_RE, '.$1'))
}
