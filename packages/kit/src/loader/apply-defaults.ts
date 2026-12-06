type SchemaObject = Record<string, any>

interface ResolvedEntry {
  default: unknown
  children?: Record<string, ResolvedEntry>
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isObject (value: unknown): value is SchemaObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getValue (obj: unknown, path: string): unknown {
  let current = obj
  for (const key of path.split('.')) {
    if (UNSAFE_KEYS.has(key) || !current || typeof current !== 'object' || !(key in current)) {
      return
    }
    current = (current as SchemaObject)[key]
  }
  return current
}

function setValue (obj: unknown, path: string, value: unknown): void {
  const keys = path.split('.')
  const last = keys.pop()
  let current = obj
  for (const key of keys) {
    if (UNSAFE_KEYS.has(key) || !current || typeof current !== 'object') {
      return
    }
    if (!(key in current)) {
      (current as SchemaObject)[key] = {}
    }
    current = (current as SchemaObject)[key]
  }
  if (last && !UNSAFE_KEYS.has(last) && current && typeof current === 'object') {
    (current as SchemaObject)[last] = value
  }
}

export async function applyDefaults<T extends SchemaObject = SchemaObject> (ref: SchemaObject, input: T): Promise<T> {
  const cache: Record<string, ResolvedEntry> = Object.create(null)

  const resolve = async (node: unknown, id: string): Promise<ResolvedEntry> => {
    if (id in cache) {
      return cache[id]!
    }
    if (!isObject(node)) {
      const entry: ResolvedEntry = { default: Array.isArray(node) ? [...node] : node }
      cache[id] = entry
      if (getValue(input, id) === undefined) {
        setValue(input, id, entry.default)
      }
      return entry
    }
    const schemaMeta = isObject(node.$schema) ? node.$schema : undefined
    const entry: ResolvedEntry = {
      default: undefined,
      children: isObject(schemaMeta?.properties)
        ? Object.assign(Object.create(null), schemaMeta.properties)
        : undefined,
    }
    cache[id] = entry
    for (const key of Object.keys(node)) {
      if (key === '$resolve' || key === '$schema' || key === '$default' || UNSAFE_KEYS.has(key)) {
        continue
      }
      entry.children ||= Object.create(null)
      entry.children![key] ||= await resolve(node[key], id ? `${id}.${key}` : key)
    }
    entry.default = getValue(input, id)
    if (entry.default === undefined && '$default' in node) {
      entry.default = node.$default
    }
    if (typeof node.$resolve === 'function') {
      entry.default = await node.$resolve(entry.default, async (key: string) => (await resolve(getValue(ref, key), key)).default)
    }
    setValue(input, id, entry.default)
    const schemaType = schemaMeta?.type
    if (entry.default === undefined && (entry.children || (schemaMeta && 'properties' in schemaMeta) || schemaType === 'object' || schemaType === 'any' || !schemaType)) {
      entry.default = Object.fromEntries(
        Object.entries(entry.children || {})
          .filter(([k, child]) => !UNSAFE_KEYS.has(k) && isObject(child) && 'default' in child)
          .map(([k, child]) => [k, child.default]),
      )
    }
    if (getValue(input, id) === undefined) {
      setValue(input, id, entry.default)
    }
    return entry
  }

  await resolve(ref, '')
  return input
}
