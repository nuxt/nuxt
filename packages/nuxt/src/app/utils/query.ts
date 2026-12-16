import { decodeQueryKey, decodeQueryValue, encodeQueryKey, encodeQueryValue } from 'ufo'

// same rules as the helpers of `vue-router/experimental`, which is optional without pages

/** Parses a query like the router: every value is an array and `?q` is `?q=`. */
export function parseQuery (search: string): Record<string, string[]> {
  const query: Record<string, string[]> = Object.create(null)
  if (search === '' || search === '?') { return query }
  for (const param of (search[0] === '?' ? search.slice(1) : search).split('&')) {
    const eqPos = param.indexOf('=')
    const key = decodeQueryKey(eqPos < 0 ? param : param.slice(0, eqPos))
    ;(query[key] ??= []).push(eqPos < 0 ? '' : decodeQueryValue(param.slice(eqPos + 1)))
  }
  return query
}

/** Stringifies a query like the router: nullish values are dropped and `''` gives `q=`. */
export function stringifyQuery (query: Record<string, unknown>): string {
  const params: string[] = []
  for (const key in query) {
    for (const value of ([] as unknown[]).concat(query[key])) {
      if (value != null) {
        params.push(encodeQueryKey(key) + '=' + encodeQueryValue(String(value)))
      }
    }
  }
  return params.join('&')
}
