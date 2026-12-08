import { klona } from 'klona'
import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { applyRuntimeConfigSchema, isObject } from './schema'
import type { RuntimeConfigIssue } from './schema'
import { runtimeConfigDiagnostics } from './diagnostics'

/**
 * Warn about each value in the app config that does not match the schema it is declared with,
 * apart from the values in `reported`, by their path, which have already been reported.
 */
export function checkAppConfig (config: Record<string, unknown>, schema: RuntimeConfigSchemaObject, reported: Record<string, unknown>): void {
  const issues = applyRuntimeConfigSchema(klona(config), schema, { env: Object.create(null), prefix: '', altPrefix: '', emptyIsValue: true, clone: klona })
    .filter(issue => !('received' in issue) || !Object.hasOwn(reported, issue.path) || !isEqual(reported[issue.path], issue.received))
  if (issues.length) {
    runtimeConfigDiagnostics.NUXT_E8024({ issues: issues.map(formatIssue).join('\n  - ') })
  }
}

function formatIssue (issue: RuntimeConfigIssue): string {
  if (!('received' in issue)) {
    return `\`${issue.path}\` is required.`
  }
  return `\`${issue.path}\` must be ${issue.expected}, but received ${formatValue(issue.received)}.`
}

function formatValue (value: unknown): string {
  if (Array.isArray(value)) {
    return 'an array'
  }
  if (isObject(value)) {
    return 'an object'
  }
  switch (typeof value) {
    case 'function': return 'a function'
    case 'bigint': return `${value}n`
    case 'string': return JSON.stringify(value)
    default: return String(value)
  }
}

function isEqual (a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => isEqual(item, b[i]))
  }
  if (isObject(a) && isObject(b) && Object.getPrototypeOf(a) === Object.getPrototypeOf(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && isEqual(a[key], b[key]))
  }
  return false
}
