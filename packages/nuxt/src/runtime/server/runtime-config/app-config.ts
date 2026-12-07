import { klona } from 'klona'
import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { applyRuntimeConfigSchema, isObject } from './schema'
import type { RuntimeConfigIssue } from './schema'
import { runtimeConfigDiagnostics } from './diagnostics'

/**
 * Warn about each value in the app config that does not match the schema it is declared with.
 * Values that are unchanged from `buildTimeConfig`, the app config set in `nuxt.config`, are
 * checked when the config is loaded, and are not reported again.
 */
export function checkAppConfig (config: Record<string, unknown>, schema: RuntimeConfigSchemaObject, buildTimeConfig: Record<string, unknown>): void {
  const issues = applyRuntimeConfigSchema(klona(config), schema, { env: Object.create(null), prefix: '', altPrefix: '' })
    .filter(issue => !('received' in issue) || JSON.stringify(getAt(buildTimeConfig, issue.path)) !== JSON.stringify(issue.received))
  if (issues.length) {
    runtimeConfigDiagnostics.NUXT_E8024({ issues: issues.map(formatIssue).join('\n  - ') })
  }
}

function formatIssue (issue: RuntimeConfigIssue): string {
  if (!('received' in issue)) {
    return `\`${issue.path}\` is required.`
  }
  const received = Array.isArray(issue.received) ? 'an array' : isObject(issue.received) ? 'an object' : JSON.stringify(issue.received)
  return `\`${issue.path}\` must be ${issue.expected}, but received ${received}.`
}

function getAt (value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    value = isObject(value) ? value[key] : undefined
  }
  return value
}
