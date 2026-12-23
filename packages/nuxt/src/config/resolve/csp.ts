import type { CSPDirective, CSPDirectives, ResolvedCSPOptions } from '@nuxt/schema'

import { bool, isPlainObject, objectOrEmpty, warnInvalid } from '../validate.ts'

const getDefaultDirectives = (): CSPDirectives => ({
  'default-src': ['\'self\''],
  'base-uri': ['\'none\''],
  'object-src': ['\'none\''],
  'frame-ancestors': ['\'none\''],
  'script-src': ['\'strict-dynamic\''],
  'style-src': ['\'self\''],
  'style-src-attr': ['\'unsafe-inline\''],
  'img-src': ['\'self\'', 'data:'],
  'font-src': ['\'self\'', 'data:'],
})

const CSP_DIRECTIVES = new Set<CSPDirective>(['default-src', 'base-uri', 'child-src', 'connect-src', 'fenced-frame-src', 'font-src', 'form-action', 'frame-ancestors', 'frame-src', 'img-src', 'manifest-src', 'media-src', 'object-src', 'report-to', 'report-uri', 'require-trusted-types-for', 'sandbox', 'script-src', 'script-src-attr', 'script-src-elem', 'style-src', 'style-src-attr', 'style-src-elem', 'trusted-types', 'upgrade-insecure-requests', 'worker-src'])

export function resolveCsp (value: unknown): false | ResolvedCSPOptions {
  if (value == null || value === false) {
    return false
  }
  if (value !== true && !isPlainObject(value)) {
    warnInvalid('csp', value, 'a boolean or an object')
    return false
  }
  const options = objectOrEmpty(value)
  for (const name in options) {
    if (options[name] !== undefined && !['directives', 'nonce', 'reportOnly'].includes(name)) {
      warnInvalid(`csp.${name}`, options[name], 'removed, as `csp` only has the options `directives`, `nonce` and `reportOnly`')
    }
  }
  if (options.enabled === false) {
    return false
  }
  const directives = getDefaultDirectives()
  for (const [name, sources] of Object.entries(objectOrEmpty(options.directives))) {
    if (sources === undefined) { continue }
    if (!CSP_DIRECTIVES.has(name as CSPDirective)) {
      warnInvalid(`csp.directives.${name}`, sources, 'a known Content Security Policy directive')
    } else if (typeof sources !== 'boolean' && !Array.isArray(sources)) {
      warnInvalid(`csp.directives.${name}`, sources, 'an array of strings or a boolean')
    } else {
      directives[name as CSPDirective] = Array.isArray(sources) ? [...sources] : sources
    }
  }
  return {
    directives,
    reportOnly: bool('csp.reportOnly', options.reportOnly, false),
    nonce: bool('csp.nonce', options.nonce, true),
  }
}
