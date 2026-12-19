import type { RuntimeConfigSchemaNode, RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import type { RuntimeConfigIssue } from './schema'
import { isObject } from './schema'
import { prerenderDiagnostics } from '../renderer/diagnostics'

/**
 * Guard the missing required values of the runtime config, so that reading one while prerendering
 * reports `NUXT_E8015` and throws. Objects containing a missing value are replaced with a proxy.
 */
export function guardMissingRuntimeConfig<T extends Record<string, unknown>> (config: T, schema: RuntimeConfigSchemaObject, issues: RuntimeConfigIssue[]): T {
  const missing = new Map(issues.map(issue => [issue.path, issue]))
  return guard(config, [schema], missing, new Map(), '')
}

function guard<T extends Record<string, unknown>> (value: T, nodes: RuntimeConfigSchemaObject[], missing: Map<string, RuntimeConfigIssue>, errors: Map<string, Error>, path: string): T {
  const target = value as Record<string, unknown>
  const children = new Map<string, RuntimeConfigSchemaNode[]>()
  for (const node of nodes) {
    for (const key in node.p) {
      children.set(key, [...children.get(key) ?? [], node.p[key]!])
    }
  }

  const rejectsEmpty = new Set<string>()
  let guarded = false
  for (const [key, childNodes] of children) {
    if (childNodes.includes('s') && !childNodes.some(acceptsEmpty)) {
      rejectsEmpty.add(key)
    }
    const childPath = path ? `${path}.${key}` : key
    const child = target[key]
    if (missing.has(childPath) && (child === undefined || (child === '' && rejectsEmpty.has(key)))) {
      delete target[key]
      guarded = true
    } else if (isObject(child)) {
      const members = childNodes.flatMap(objectMembers)
      if (members.length) {
        target[key] = guard(child, members, missing, errors, childPath)
      }
    }
  }
  if (!guarded) {
    return value
  }
  return new Proxy(value, {
    get (target, key, receiver) {
      const child = typeof key === 'string' ? target[key] : undefined
      const issue = typeof key === 'string' && (child === undefined || (child === '' && rejectsEmpty.has(key))) ? missing.get(path ? `${path}.${key}` : key) : undefined
      if (!issue) {
        return Reflect.get(target, key, receiver)
      }
      let error = errors.get(issue.path)
      if (!error) {
        error = prerenderDiagnostics.NUXT_E8015({ path: issue.path, env: issue.env }, { method: 'error' })
        errors.set(issue.path, error)
      }
      throw error
    },
  })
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
  return 'o' in node && node.o.some(member => member === 's' || acceptsEmpty(member))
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
