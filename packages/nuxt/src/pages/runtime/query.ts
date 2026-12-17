import { _normalizeQuery, _parseQuery, _stringifyQuery } from 'vue-router/experimental'
import type { _LocationQueryRaw } from 'vue-router/experimental'
import type { LocationQueryRaw } from 'vue-router'

import routerOptions from '#build/router.options.mjs'

/** Parses a query like the experimental router: every value is an array and `?q` is `?q=`. */
export const parseQuery: (search: string) => Record<string, string[]> = _parseQuery as (search: string) => Record<string, string[]>

/** Normalizes a query like the experimental router: every value is an array and nullish values are dropped. */
export const normalizeQuery: (query: LocationQueryRaw) => Record<string, string[]> = _normalizeQuery as (query: LocationQueryRaw) => Record<string, string[]>

/** Stringifies a query like the experimental router: nullish values are dropped. */
export function stringifyQuery (query: LocationQueryRaw): string {
  // `_normalizeQuery` drops `null` too, the classic type allows it
  const normalized = _normalizeQuery(query as _LocationQueryRaw)
  return (routerOptions.stringifyQuery || _stringifyQuery)(normalized)
}
