import { stringifyQuery as _stringifyQuery } from 'vue-router'
import type { LocationQuery, LocationQueryRaw } from 'vue-router'

import routerOptions from '#build/router.options.mjs'

// TODO: use the query helpers of `vue-router/experimental` once they are exported, this is a copy of `experimental_parseQuery`

const PLUS_RE = /\+/g

function decode (text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Parses a query like the experimental router: every value is an array and `?q` is `?q=`. */
export function parseQuery (search: string): Record<string, string[]> {
  const query: Record<string, string[]> = Object.create(null)
  if (search === '' || search === '?') { return query }
  for (const param of (search[0] === '?' ? search.slice(1) : search).split('&')) {
    const text = param.replace(PLUS_RE, ' ')
    const eqPos = text.indexOf('=')
    const key = decode(eqPos < 0 ? text : text.slice(0, eqPos))
    ;(query[key] ??= []).push(eqPos < 0 ? '' : decode(text.slice(eqPos + 1)))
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
