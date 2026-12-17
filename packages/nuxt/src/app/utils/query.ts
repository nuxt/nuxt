// The same rules as `vue-router/experimental`, which is optional without pages:
// every value is an array, `?q` is `?q=`, and nullish values are dropped.
// The encoders are copied from `vue-router` (`encoding.ts`) because this module
// also runs when `vue-router` is not installed (`pages: false`).

const HASH_RE = /#/g // %23
const AMPERSAND_RE = /&/g // %26
const EQUAL_RE = /=/g // %3D
const IM_RE = /\?/g // %3F
const PLUS_RE = /\+/g // %2B
const APOSTROPHE_RE = /'/g // %27
const ENC_BRACKET_OPEN_RE = /%5B/g // [
const ENC_BRACKET_CLOSE_RE = /%5D/g // ]
const ENC_CARET_RE = /%5E/g // ^
const ENC_BACKTICK_RE = /%60/g // `
const ENC_CURLY_OPEN_RE = /%7B/g // {
const ENC_PIPE_RE = /%7C/g // |
const ENC_CURLY_CLOSE_RE = /%7D/g // }
const ENC_SPACE_RE = /%20/g // space

function commonEncode (text: string | number | null | undefined): string {
  // 0 must become '0'
  return text == null
    ? ''
    : encodeURI('' + text)
        .replace(ENC_PIPE_RE, '|')
        .replace(ENC_BRACKET_OPEN_RE, '[')
        .replace(ENC_BRACKET_CLOSE_RE, ']')
}

function encodeQueryValue (text: string | number): string {
  return (
    commonEncode(text)
    // Encode the space as +, encode the + to differentiate it from the space
      .replace(PLUS_RE, '%2B')
      .replace(ENC_SPACE_RE, '+')
      .replace(HASH_RE, '%23')
      .replace(AMPERSAND_RE, '%26')
      .replace(APOSTROPHE_RE, '%27')
      .replace(ENC_BACKTICK_RE, '`')
      .replace(ENC_CURLY_OPEN_RE, '{')
      .replace(ENC_CURLY_CLOSE_RE, '}')
      .replace(ENC_CARET_RE, '^')
  )
}

function encodeQueryKey (text: string | number): string {
  return encodeQueryValue(text).replace(EQUAL_RE, '%3D')
}

/** Encodes a pathname like `vue-router`: it keeps sub-delimiters such as `&` and `+`. */
export function encodePath (text: string | number | null | undefined): string {
  return commonEncode(text).replace(HASH_RE, '%23').replace(IM_RE, '%3F')
}

function decode (text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Normalizes a query like the router: every value is an array and nullish values are dropped. */
export function normalizeQuery (query: Record<string, unknown> | undefined): Record<string, string[]> {
  const normalized: Record<string, string[]> = Object.create(null)
  for (const key in query) {
    const values = (Array.isArray(query[key]) ? query[key] : [query[key]])
      .filter(value => value != null)
      .map(String)
    if (values.length) { normalized[key] = values }
  }
  return normalized
}

/** Parses a query like the router: every value is an array and `?q` is `?q=`. */
export function parseQuery (search: string): Record<string, string[]> {
  const query: Record<string, string[]> = Object.create(null)
  if (search === '' || search === '?') { return query }
  for (const param of (search[0] === '?' ? search.slice(1) : search).split('&')) {
    // a `+` is a space, like `URLSearchParams`
    const searchParam = param.replace(PLUS_RE, ' ')
    const eqPos = searchParam.indexOf('=')
    const key = decode(eqPos < 0 ? searchParam : searchParam.slice(0, eqPos))
    ;(query[key] ??= []).push(eqPos < 0 ? '' : decode(searchParam.slice(eqPos + 1)))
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
