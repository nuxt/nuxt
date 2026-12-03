import type { RuntimeConfigSchemaNode, RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import type { RuntimeConfigIssue } from './schema'
import { isObject } from './schema'
import { prerenderDiagnostics } from '../renderer/diagnostics'

interface MissingValue {
  issue: RuntimeConfigIssue
  acceptsEmpty: boolean
}

/**
 * Guard the missing required values of the runtime config, so that reading one while prerendering
 * reports `NUXT_E8015` and throws. Objects containing a missing value are replaced with a proxy.
 */
export function guardMissingRuntimeConfig<T extends Record<string, unknown>> (config: T, schema: RuntimeConfigSchemaObject, issues: RuntimeConfigIssue[]): T {
  const missing = new Map<string, MissingValue>(issues.map(issue => [
    issue.path,
    { issue, acceptsEmpty: acceptsEmptyAt(schema, issue.path.split('.')) },
  ]))
  return guard(config, [schema], missing, new Map(), '')
}

function guard<T extends Record<string, unknown>> (value: T, nodes: RuntimeConfigSchemaObject[], missing: Map<string, MissingValue>, errors: Map<string, Error>, path: string): T {
  let guarded = false
  const target = value as Record<string, unknown>
  for (const node of nodes) {
    for (const key in node.p) {
      const childPath = path ? `${path}.${key}` : key
      const child = target[key]
      const missingValue = missing.get(childPath)
      if (missingValue && (child === undefined || (child === '' && !missingValue.acceptsEmpty))) {
        delete target[key]
        guarded = true
      } else if (isObject(child)) {
        const members = objectMembers(node.p[key]!)
        if (members.length) {
          target[key] = guard(child, members, missing, errors, childPath)
        }
      }
    }
  }
  if (!guarded) {
    return value
  }
  return new Proxy(value, {
    get (target, key, receiver) {
      const child = typeof key === 'string' ? target[key] : undefined
      const missingValue = typeof key === 'string' && (child === undefined || child === '') ? missing.get(path ? `${path}.${key}` : key) : undefined
      if (!missingValue || (child === '' && missingValue.acceptsEmpty)) {
        return Reflect.get(target, key, receiver)
      }
      let error = errors.get(missingValue.issue.path)
      if (!error) {
        error = prerenderDiagnostics.NUXT_E8015({ path: missingValue.issue.path, env: missingValue.issue.env }, { method: 'error' })
        errors.set(missingValue.issue.path, error)
      }
      throw error
    },
  })
}

function objectMembers (node: RuntimeConfigSchemaNode): RuntimeConfigSchemaObject[] {
  if (typeof node !== 'object') {
    return []
  }
  if ('p' in node) {
    return [node]
  }
  return 'o' in node ? node.o.flatMap(objectMembers) : []
}

function acceptsEmptyAt (node: RuntimeConfigSchemaNode | undefined, path: string[]): boolean {
  if (!node) {
    return false
  }
  if (typeof node === 'object' && 'o' in node) {
    return node.o.some(member => acceptsEmptyAt(member, path))
  }
  if (path.length) {
    return typeof node === 'object' && 'p' in node ? acceptsEmptyAt(node.p[path[0]!], path.slice(1)) : false
  }
  return acceptsEmpty(node)
}

function acceptsEmpty (node: RuntimeConfigSchemaNode): boolean {
  if (node === '*') {
    return true
  }
  if (typeof node !== 'object') {
    return false
  }
  if ('e' in node) {
    return node.e.includes('')
  }
  return 'o' in node && node.o.some(acceptsEmpty)
}
