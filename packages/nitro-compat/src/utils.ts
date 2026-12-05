import { kServerApi } from '@nuxt/kit/internal'
import type { ServerApi } from '@nuxt/schema'

export const GLOB_SUFFIX_RE = /\/[^/*]*\*[\s\S]*$/

export function toArray<T> (value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value]
}

/** The server API a registration was resolved for, when the module named one. */
export function serverApiOf (entry: object | undefined): ServerApi | undefined {
  return (entry as Record<symbol, ServerApi | undefined> | undefined)?.[kServerApi]
}
