import type { CSPDirectives, CSPHashAlgorithm, CSPNonceDirective, CSPPreset, ResolvedCSPOptions } from '@nuxt/schema'

import { bool, isPlainObject, oneOf, warnInvalid } from '../validate.ts'

const CSP_PRESETS: readonly CSPPreset[] = ['strict', 'none']
const CSP_HASH_ALGORITHMS: readonly CSPHashAlgorithm[] = ['sha256', 'sha384', 'sha512']
const CSP_NONCE_DIRECTIVES: readonly CSPNonceDirective[] = ['script-src', 'script-src-elem', 'style-src', 'style-src-elem']

const ARRAY_DIRECTIVES = new Set<keyof CSPDirectives>([
  'default-src',
  'base-uri',
  'child-src',
  'connect-src',
  'fenced-frame-src',
  'font-src',
  'form-action',
  'frame-ancestors',
  'frame-src',
  'img-src',
  'manifest-src',
  'media-src',
  'object-src',
  'script-src',
  'script-src-attr',
  'script-src-elem',
  'style-src',
  'style-src-attr',
  'style-src-elem',
  'worker-src',
  'require-trusted-types-for',
  'trusted-types',
])

const UNSAFE_CSP_TOKEN_RE = /[;\r\n]/
const REPORTING_KEY_RE = /^[a-z*][a-z\d_.*-]*$/
const UNSAFE_REPORTING_URL_RE = /["\r\n;]/

function resolveReporting (path: string, value: unknown): Record<string, string> | undefined {
  if (value == null) {
    return undefined
  }
  if (!isPlainObject(value)) {
    warnInvalid(path, value, 'an object mapping endpoint names to URLs')
    return undefined
  }
  const endpoints: Record<string, string> = {}
  let count = 0
  for (const [key, rawUrl] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue
    }
    if (!REPORTING_KEY_RE.test(key)) {
      warnInvalid(`${path}.${key}`, key, 'a valid Reporting-Endpoints token name')
      continue
    }
    if (typeof rawUrl !== 'string' || !rawUrl.trim() || UNSAFE_REPORTING_URL_RE.test(rawUrl)) {
      warnInvalid(`${path}.${key}`, rawUrl, 'a URL string without `"`, `;`, `\\r`, or `\\n`')
      continue
    }
    endpoints[key] = rawUrl.trim()
    count++
  }
  return count > 0 ? endpoints : undefined
}

function validateToken (path: string, value: unknown): string | undefined {
  if (typeof value !== 'string') {
    warnInvalid(path, value, 'a string')
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  if (UNSAFE_CSP_TOKEN_RE.test(trimmed)) {
    warnInvalid(path, value, 'a CSP token without `;`, `\\r`, or `\\n`')
    return undefined
  }
  return trimmed
}

function resolveDirectives (path: string, value: unknown): CSPDirectives {
  if (value == null) {
    return {}
  }
  if (!isPlainObject(value)) {
    warnInvalid(path, value, 'an object')
    return {}
  }

  const directives: CSPDirectives = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue
    }
    if (raw === undefined) {
      continue
    }
    const fieldPath = `${path}.${key}`

    if (key === 'upgrade-insecure-requests') {
      directives['upgrade-insecure-requests'] = bool(fieldPath, raw, false)
      continue
    }

    if (key === 'sandbox') {
      if (typeof raw === 'boolean') {
        directives.sandbox = raw
      } else if (Array.isArray(raw)) {
        const tokens: string[] = []
        for (let i = 0; i < raw.length; i++) {
          const token = validateToken(`${fieldPath}[${i}]`, raw[i])
          if (token) {
            tokens.push(token)
          }
        }
        directives.sandbox = tokens
      } else {
        warnInvalid(fieldPath, raw, 'a boolean or an array of sandbox tokens')
      }
      continue
    }

    if (key === 'report-to') {
      if (raw === false) {
        directives['report-to'] = false
      } else {
        const token = validateToken(fieldPath, raw)
        if (token) {
          directives['report-to'] = token
        }
      }
      continue
    }

    if (key === 'report-uri') {
      if (raw === false) {
        directives['report-uri'] = false
      } else if (typeof raw === 'string') {
        const token = validateToken(fieldPath, raw)
        if (token) {
          directives['report-uri'] = token
        }
      } else if (Array.isArray(raw)) {
        const tokens: string[] = []
        for (let i = 0; i < raw.length; i++) {
          const token = validateToken(`${fieldPath}[${i}]`, raw[i])
          if (token) {
            tokens.push(token)
          }
        }
        directives['report-uri'] = tokens
      } else {
        warnInvalid(fieldPath, raw, '`false`, a string, or an array of strings')
      }
      continue
    }

    if (ARRAY_DIRECTIVES.has(key as keyof CSPDirectives)) {
      if (raw === false) {
        (directives as Record<string, unknown>)[key] = false
      } else if (Array.isArray(raw)) {
        const tokens: string[] = []
        for (let i = 0; i < raw.length; i++) {
          const token = validateToken(`${fieldPath}[${i}]`, raw[i])
          if (token) {
            tokens.push(token)
          }
        }
        ;(directives as Record<string, unknown>)[key] = tokens
      } else {
        warnInvalid(fieldPath, raw, '`false` or an array of strings')
      }
      continue
    }

    warnInvalid(fieldPath, raw, 'a known Content Security Policy directive')
  }

  return directives
}

function resolveNonce (path: string, value: unknown): ResolvedCSPOptions['nonce'] {
  if (value == null || value === true) {
    return {}
  }
  if (value === false) {
    return false
  }
  if (!isPlainObject(value)) {
    warnInvalid(path, value, 'a boolean or `{ directives?: [...] }`')
    return {}
  }
  if (value.directives == null) {
    return {}
  }
  if (!Array.isArray(value.directives)) {
    warnInvalid(`${path}.directives`, value.directives, 'an array of nonceable directives')
    return {}
  }
  const directives: CSPNonceDirective[] = []
  for (let i = 0; i < value.directives.length; i++) {
    const item = value.directives[i]
    if (CSP_NONCE_DIRECTIVES.includes(item as CSPNonceDirective)) {
      if (!directives.includes(item as CSPNonceDirective)) {
        directives.push(item as CSPNonceDirective)
      }
    } else {
      warnInvalid(`${path}.directives[${i}]`, item, `one of ${CSP_NONCE_DIRECTIVES.map(d => `\`${JSON.stringify(d)}\``).join(', ')}`)
    }
  }
  return { directives }
}

function resolveSri (path: string, value: unknown): ResolvedCSPOptions['sri'] {
  if (value == null || value === true) {
    return { algorithm: 'sha384' }
  }
  if (value === false) {
    return false
  }
  if (!isPlainObject(value)) {
    warnInvalid(path, value, 'a boolean or `{ algorithm?: "sha256" | "sha384" | "sha512" }`')
    return { algorithm: 'sha384' }
  }
  return {
    algorithm: oneOf(`${path}.algorithm`, value.algorithm, CSP_HASH_ALGORITHMS, 'sha384'),
  }
}

export function resolveCsp (value: unknown): false | ResolvedCSPOptions {
  if (value == null || value === false) {
    return false
  }

  if (value === true) {
    return {
      enabled: true,
      preset: 'strict',
      reportOnly: false,
      directives: {},
      nonce: {},
      sri: { algorithm: 'sha384' },
      hashAlgorithm: 'sha256',
      ssgMeta: true,
    }
  }

  if (typeof value === 'string') {
    const preset = oneOf('csp', value, CSP_PRESETS, 'strict')
    return {
      enabled: true,
      preset,
      reportOnly: false,
      directives: {},
      nonce: {},
      sri: { algorithm: 'sha384' },
      hashAlgorithm: 'sha256',
      ssgMeta: true,
    }
  }

  if (!isPlainObject(value)) {
    warnInvalid('csp', value, 'a boolean, `"strict"`, `"none"`, or an options object')
    return false
  }

  const enabled = bool('csp.enabled', value.enabled, true)
  if (!enabled) {
    return false
  }

  const reporting = resolveReporting('csp.reporting', value.reporting)

  return {
    enabled: true,
    preset: oneOf('csp.preset', value.preset, CSP_PRESETS, 'strict'),
    reportOnly: bool('csp.reportOnly', value.reportOnly, false),
    directives: resolveDirectives('csp.directives', value.directives),
    nonce: resolveNonce('csp.nonce', value.nonce),
    sri: resolveSri('csp.sri', value.sri),
    hashAlgorithm: oneOf('csp.hashAlgorithm', value.hashAlgorithm, CSP_HASH_ALGORITHMS, 'sha256'),
    ssgMeta: bool('csp.ssgMeta', value.ssgMeta, true),
    ...(reporting && { reporting }),
  }
}
