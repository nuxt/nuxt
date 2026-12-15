import { parseQuery as _parseQuery, stringifyQuery as _stringifyQuery } from 'vue-router'
import type { LocationQuery, LocationQueryRaw } from 'vue-router'

import routerOptions from '#build/router.options.mjs'

// TODO: use the query helpers of `vue-router/experimental` once they are exported

/** Parses a query like the experimental router: every value is an array and `?q` is `?q=`. */
export function parseQuery (search: string): Record<string, string[]> {
  const query = _parseQuery(search[0] === '?' ? search.slice(1) : search) as Record<string, string[]>
  for (const key in query) {
    query[key] = ([] as Array<string | null>).concat(query[key]!).map(value => value ?? '')
  }
  return query
}

/** Stringifies a query like the experimental router: nullish values are dropped. */
export function stringifyQuery (query: LocationQueryRaw): string {
  const normalized: LocationQuery = {}
  for (const key in query) {
    const values = ([] as unknown[]).concat(query[key]).filter(value => value != null).map(String)
    if (values.length) {
      normalized[key] = values
    }
  }
  return (routerOptions.stringifyQuery || _stringifyQuery)(normalized)
}
