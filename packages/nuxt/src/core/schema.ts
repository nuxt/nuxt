import { mkdir, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { join, resolve } from 'pathe'
import { addTypeTemplate, defineNuxtModule, findPath, getLayerDirectories } from '@nuxt/kit'
import { configDiagnostics, getRuntimeConfigSchema, runtimeConfigSchemaToType } from '@nuxt/kit/internal'
import type { Nuxt, NuxtJSONSchema } from 'nuxt/schema'
import type { AppConfigSchemaEntry, RuntimeConfigSchemaNode } from '@nuxt/schema/internal'
import { linkToAlias } from '../utils.ts'

const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema'

export default defineNuxtModule({
  meta: {
    name: 'nuxt:nuxt-config-schema',
  },
  async setup (_, nuxt) {
    for (const layer of getLayerDirectories(nuxt)) {
      const filePath = await findPath(join(layer.root, 'nuxt.schema'))
      if (filePath) {
        configDiagnostics.NUXT_B5045({ filePath: linkToAlias(filePath, nuxt) })
      }
    }

    addTypeTemplate({
      filename: 'types/app-config-schema.d.ts',
      dependsOn: [],
      getContents: ({ nuxt }) => renderAppConfigSchemaTypes(nuxt),
    }, { nuxt: true, node: true, shared: true, nitro: true })

    let schema: NuxtJSONSchema
    nuxt.hook('modules:done', async () => {
      schema = createAppConfigJSONSchema(nuxt.options._appConfigSchemas ?? [])
      await nuxt.callHook('schema:resolved', schema)
    })

    async function writeSchema () {
      const schemaDir = resolve(nuxt.options.buildDir, 'schema')
      await mkdir(schemaDir, { recursive: true })
      await writeFile(resolve(schemaDir, 'nuxt.schema.json'), JSON.stringify(schema, null, 2), 'utf8')
    }

    nuxt.hook('prepare:types', async () => {
      if (nuxt.options._prepare) {
        await writeSchema()
      }
    })
    nuxt.hook('build:done', writeSchema)
  },
})

function renderAppConfigSchemaTypes (nuxt: Nuxt) {
  const node = getRuntimeConfigSchema(nuxt.options.appConfig, nuxt.options._appConfigSchemas, { infer: false })
  const output = runtimeConfigSchemaToType(node, nuxt.options.appConfig)
  const input = runtimeConfigSchemaToType(withoutRequired(node), undefined)
  const augmentation = `{
  interface CustomAppConfig extends SchemaAppConfig {}
  interface AppConfigInput extends SchemaAppConfigInput {}
}`
  return `type SchemaAppConfig = ${output}
type SchemaAppConfigInput = ${input}

declare module 'nuxt/schema' ${augmentation}
declare module '@nuxt/schema' ${augmentation}

export {}
`
}

function withoutRequired (node: RuntimeConfigSchemaNode): RuntimeConfigSchemaNode {
  if (typeof node !== 'object' || 'e' in node) {
    return node
  }
  if ('o' in node) {
    return { o: node.o.map(withoutRequired) }
  }
  if ('a' in node) {
    return { a: withoutRequired(node.a) }
  }
  return { p: Object.fromEntries(Object.entries(node.p).map(([key, child]) => [key, withoutRequired(child)])) }
}

/**
 * Merge the JSON Schemas of the app config values declared with a schema. A schema from
 * `nuxt.config` takes precedence over one from a module, and a schema for a nested value over
 * the schema of the object containing it.
 */
export function createAppConfigJSONSchema (entries: AppConfigSchemaEntry[]): NuxtJSONSchema {
  const schema: NuxtJSONSchema = { $schema: JSON_SCHEMA_DIALECT, type: 'object', properties: { appConfig: { type: 'object', properties: {} } } }
  const sorted = [...entries].sort((a, b) => Number(!a.module) - Number(!b.module) || a.path.length - b.path.length)
  for (const entry of sorted) {
    const path = ['appConfig', ...entry.path]
    let parent = schema as unknown as Record<string, unknown>
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i]!
      inlineRef(schema, parent)
      relaxCombinators(schema, parent, path.slice(i))
      parent = childSchema(parent, key) ?? setProperty(parent, key, { type: 'object', properties: {} })
    }
    const key = path.at(-1)!
    inlineRef(schema, parent)
    relaxCombinators(schema, parent, [key])
    const existing = childSchema(parent, key)
    const json = hoistDefinitions(schema, `#${path.map(key => `/properties/${escapePointer(key)}`).join('')}`, structuredClone(entry.json), !!existing && typeof existing.$anchor === 'string' && existing.$anchor === entry.json.$anchor)
    setProperty(parent, key, existing ? mergeJSONSchema(json, existing, schema) : json)
    const required = new Set(Array.isArray(parent.required) ? parent.required : [])
    if (entry.required) {
      required.add(key)
    } else {
      required.delete(key)
    }
    if (required.size) {
      parent.required = [...required]
    } else {
      delete parent.required
    }
  }
  return schema
}

function escapePointer (key: string) {
  return key.replace(/~/g, '~0').replace(/\//g, '~1')
}

function unescapePointer (segment: string) {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~')
}

function childSchema (parent: Record<string, unknown>, key: string) {
  const properties = isObject(parent.properties) ? parent.properties : undefined
  const child = properties && Object.hasOwn(properties, key) ? properties[key] : undefined
  return isObject(child) ? child : undefined
}

function setProperty (parent: Record<string, unknown>, key: string, value: Record<string, unknown>) {
  const properties = isObject(parent.properties) ? parent.properties : parent.properties = {}
  if (!Object.hasOwn(properties, key)) {
    for (const keyword of STRICT_KEYWORDS) {
      if (parent[keyword] === false) {
        delete parent[keyword]
      }
    }
  }
  setOwn(properties, key, value)
  return value
}

const STRICT_KEYWORDS = ['additionalProperties', 'unevaluatedProperties']
const COMBINATOR_KEYWORDS = ['allOf', 'anyOf', 'oneOf'] as const

function inlineRef (root: NuxtJSONSchema, target: Record<string, unknown>): boolean {
  const seen = new Set<string>()
  let unresolved = false
  while (typeof target.$ref === 'string') {
    const ref = target.$ref
    delete target.$ref
    if (seen.has(ref)) {
      unresolved = true
      break
    }
    seen.add(ref)
    const resolved = resolveRef(root, ref)
    if (!resolved || resolved === target) {
      unresolved = true
      break
    }
    const clone = structuredClone(resolved)
    stripAnchors(clone)
    const merged = withMissingKeys(target, clone)
    if (isObject(target.properties) && isObject(clone.properties)) {
      const properties = withMissingKeys(target.properties, clone.properties)
      for (const key of Object.keys(target.properties)) {
        if (Object.hasOwn(clone.properties, key)) {
          setOwn(properties, key, { allOf: [target.properties[key], clone.properties[key]] })
        }
      }
      merged.properties = properties
    }
    if (Array.isArray(target.required) && Array.isArray(clone.required)) {
      merged.required = [...new Set([...target.required, ...clone.required])]
    }
    if (Array.isArray(target.allOf) && Array.isArray(clone.allOf)) {
      merged.allOf = [...target.allOf, ...clone.allOf]
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      if (Array.isArray(target[keyword]) && Array.isArray(clone[keyword])) {
        merged.allOf = [...Array.isArray(merged.allOf) ? merged.allOf : [], { [keyword]: clone[keyword] }]
      }
    }
    replaceObject(target, merged)
  }
  return !unresolved
}

function resolveRef (root: NuxtJSONSchema, ref: string): Record<string, unknown> | undefined {
  if (!ref.startsWith('#')) {
    return undefined
  }
  if (ref === '#') {
    return root as unknown as Record<string, unknown>
  }
  if (ref.startsWith('#/')) {
    let current: unknown = root
    for (const raw of ref.slice(2).split('/')) {
      const segment = decodePointerSegment(raw)
      if (Array.isArray(current)) {
        if (!/^(?:0|[1-9]\d*)$/.test(segment)) {
          return undefined
        }
        current = current[Number(segment)]
      } else if (isObject(current) && Object.hasOwn(current, segment)) {
        current = current[segment]
      } else {
        return undefined
      }
    }
    return isObject(current) ? current : undefined
  }
  return findAnchor(root, ref.slice(1))
}

function decodePointerSegment (raw: string) {
  try {
    return unescapePointer(decodeURIComponent(raw))
  } catch {
    return unescapePointer(raw)
  }
}

function findAnchor (value: unknown, name: string): Record<string, unknown> | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAnchor(item, name)
      if (found) {
        return found
      }
    }
  } else if (isObject(value)) {
    if (value.$anchor === name) {
      return value
    }
    for (const [keyword, child] of Object.entries(value)) {
      if (SCHEMA_MAP_KEYWORDS.has(keyword) && isObject(child)) {
        for (const item of Object.values(child)) {
          const found = findAnchor(item, name)
          if (found) {
            return found
          }
        }
      } else if (!VALUE_KEYWORDS.has(keyword)) {
        const found = findAnchor(child, name)
        if (found) {
          return found
        }
      }
    }
  }
}

function stripAnchors (value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(stripAnchors)
  } else if (isObject(value)) {
    if (typeof value.$anchor === 'string') {
      delete value.$anchor
    }
    for (const [keyword, child] of Object.entries(value)) {
      if (SCHEMA_MAP_KEYWORDS.has(keyword) && isObject(child)) {
        Object.values(child).forEach(stripAnchors)
      } else if (!VALUE_KEYWORDS.has(keyword)) {
        stripAnchors(child)
      }
    }
  }
}

function relaxCombinators (root: NuxtJSONSchema, node: Record<string, unknown>, subpath: string[], seen = new Set<string>()): boolean {
  let anyChanged = false
  for (const keyword of COMBINATOR_KEYWORDS) {
    const branches = node[keyword]
    if (!Array.isArray(branches)) {
      continue
    }
    let changed = false
    for (const branch of branches) {
      if (isObject(branch) && relaxBranch(root, branch, subpath, seen)) {
        changed = true
      }
    }
    if (changed) {
      anyChanged = true
      if (keyword === 'oneOf') {
        if (!Array.isArray(node.anyOf)) {
          node.anyOf = branches
        } else {
          node.allOf = [...Array.isArray(node.allOf) ? node.allOf : [], { anyOf: branches }]
        }
        delete node.oneOf
      }
    }
  }
  return anyChanged
}

function relaxBranch (root: NuxtJSONSchema, branch: Record<string, unknown>, subpath: string[], seen: Set<string>): boolean {
  if (typeof branch.$ref === 'string') {
    if (seen.has(branch.$ref)) {
      return false
    }
    const nextSeen = new Set(seen)
    nextSeen.add(branch.$ref)
    const clone = structuredClone(branch)
    const resolved = inlineRef(root, clone)
    const relaxed = relaxBranch(root, clone, subpath, nextSeen)
    if (!resolved || relaxed) {
      replaceObject(branch, clone)
      return true
    }
    return false
  }

  const [key, ...rest] = subpath
  if (!key) {
    return false
  }
  let changed = false
  const restrictsUnknown = (Object.hasOwn(branch, 'additionalProperties') && branch.additionalProperties !== true)
    || (Object.hasOwn(branch, 'unevaluatedProperties') && branch.unevaluatedProperties !== true)
  const properties = isObject(branch.properties) ? branch.properties : undefined

  if (rest.length === 0) {
    if (properties && Object.hasOwn(properties, key)) {
      if (restrictsUnknown) {
        const prev = properties[key]
        if (!isObject(prev) || Object.keys(prev).length > 0) {
          setOwn(properties, key, {})
          changed = true
        }
      } else {
        clearProperty(branch, properties, key, false)
        changed = true
      }
    } else if (restrictsUnknown) {
      const target = properties ?? (branch.properties = {})
      setOwn(target, key, {})
      changed = true
    }
    if (Array.isArray(branch.required) && branch.required.includes(key)) {
      const remaining = branch.required.filter(name => name !== key)
      if (remaining.length) {
        branch.required = remaining
      } else {
        delete branch.required
      }
      changed = true
    }
  } else if (properties && Object.hasOwn(properties, key)) {
    const child = properties[key]
    if (!isObject(child)) {
      if (child === false) {
        clearProperty(branch, properties, key, restrictsUnknown)
        changed = true
      }
    } else if (cannotBeObject(root, child)) {
      clearProperty(branch, properties, key, restrictsUnknown)
      changed = true
    } else if (relaxBranch(root, child, rest, new Set())) {
      changed = true
    }
  } else if (restrictsUnknown) {
    const target = properties ?? (branch.properties = {})
    setOwn(target, key, {})
    changed = true
  }

  if (relaxCombinators(root, branch, subpath, seen)) {
    changed = true
  }

  return changed
}

function clearProperty (branch: Record<string, unknown>, properties: Record<string, unknown>, key: string, restrictsUnknown: boolean) {
  if (restrictsUnknown) {
    setOwn(properties, key, {})
  } else {
    delete properties[key]
    if (!Object.keys(properties).length) {
      delete branch.properties
    }
  }
}

function cannotBeObject (root: NuxtJSONSchema, schema: Record<string, unknown>, seen = new Set<string>()): boolean {
  let current: Record<string, unknown> | undefined = schema
  const branchSeen = new Set(seen)
  while (current) {
    if (typeof current.type === 'string' && current.type !== 'object') {
      return true
    }
    if (Array.isArray(current.type) && !current.type.includes('object')) {
      return true
    }
    if (Object.hasOwn(current, 'const') && !isObject(current.const)) {
      return true
    }
    if (Array.isArray(current.enum) && !current.enum.some(isObject)) {
      return true
    }
    if (Array.isArray(current.allOf) && current.allOf.some(branch => branch === false || (isObject(branch) && cannotBeObject(root, branch, branchSeen)))) {
      return true
    }
    for (const keyword of ['anyOf', 'oneOf'] as const) {
      const branches = current[keyword]
      if (Array.isArray(branches) && branches.length && branches.every(branch => branch === false || (isObject(branch) && cannotBeObject(root, branch, branchSeen)))) {
        return true
      }
    }
    if (typeof current.$ref !== 'string' || branchSeen.has(current.$ref)) {
      break
    }
    branchSeen.add(current.$ref)
    current = resolveRef(root, current.$ref)
  }
  return false
}

function hasObjectCombinator (root: NuxtJSONSchema, schema: Record<string, unknown>): boolean {
  return COMBINATOR_KEYWORDS.some(keyword => Array.isArray(schema[keyword]) && schema[keyword].length > 0)
    && !cannotBeObject(root, schema)
}

function replaceObject (target: Record<string, unknown>, source: Record<string, unknown>) {
  for (const key of Object.keys(target)) {
    if (!Object.hasOwn(source, key)) {
      delete target[key]
    }
  }
  for (const [key, value] of Object.entries(source)) {
    setOwn(target, key, value)
  }
}

function mergeJSONSchema (first: Record<string, unknown>, second: Record<string, unknown>, root: NuxtJSONSchema): Record<string, unknown> {
  if (!isObject(first.properties)) {
    return first
  }
  if (typeof second.$ref === 'string') {
    inlineRef(root, second)
  }
  if (!isObject(second.properties) && !hasObjectCombinator(root, second)) {
    return first
  }
  for (const key of Object.keys(first.properties)) {
    relaxCombinators(root, second, [key])
  }
  const merged = withMissingKeys(first, second)
  const properties = isObject(second.properties)
    ? withMissingKeys(first.properties, second.properties)
    : { ...first.properties }
  if (isObject(second.properties)) {
    for (const key of Object.keys(first.properties)) {
      const a = first.properties[key]
      const b = Object.hasOwn(second.properties, key) ? second.properties[key] : undefined
      if (isObject(a) && isObject(b)) {
        setOwn(properties, key, mergeJSONSchema(a, b, root))
      }
    }
  }
  merged.properties = properties
  const firstProperties = first.properties
  const required = new Set([
    ...Array.isArray(first.required) ? first.required : [],
    ...Array.isArray(second.required) ? second.required.filter(key => !Object.hasOwn(firstProperties, key)) : [],
  ])
  if (required.size) {
    merged.required = [...required]
  } else {
    delete merged.required
  }
  for (const keyword of STRICT_KEYWORDS) {
    if (!isDeepStrictEqual(first[keyword], second[keyword])) {
      delete merged[keyword]
    }
  }
  return merged
}

const LOCAL_DEFINITION_RE = /^#\/\$defs\/([^/]+)(\/.*)?$/
const VALUE_KEYWORDS = new Set(['const', 'default', 'enum', 'examples'])
const SCHEMA_MAP_KEYWORDS = new Set(['$defs', 'dependentSchemas', 'patternProperties', 'properties'])

/**
 * Move the `$defs` of `json`, a JSON Schema placed at `location` within `root`, to the root,
 * reusing identical definitions and renaming conflicting ones. An anchor is renamed unless the
 * entry merges into the schema at `location` and declares it at its own root, where the two
 * declarations coalesce and renaming would strand the references the merge keeps.
 */
function hoistDefinitions (root: NuxtJSONSchema, location: string, json: Record<string, unknown>, merge = false) {
  const { $defs, ...rest } = json
  const definitions = isObject($defs) ? $defs : {}
  const target = root.$defs ||= {}
  const anchorRenames = uniqueAnchors(root, json, merge && typeof json.$anchor === 'string' ? json.$anchor : undefined)
  const rewrite = (value: unknown, renames: Map<string, string>): unknown => {
    if (Array.isArray(value)) {
      value.forEach(item => rewrite(item, renames))
    } else if (isObject(value)) {
      for (const [keyword, child] of Object.entries(value)) {
        if (keyword === '$ref' && typeof child === 'string' && child.startsWith('#')) {
          const [, segment, path] = child.match(LOCAL_DEFINITION_RE) ?? []
          const renamed = segment ? renames.get(unescapePointer(segment)) : undefined
          const anchor = segment || child.length === 1 || child.startsWith('#/') ? undefined : anchorRenames.get(child.slice(1))
          if (renamed) {
            value.$ref = `#/$defs/${escapePointer(renamed)}${path ?? ''}`
          } else if (anchor) {
            value.$ref = `#${anchor}`
          } else if (!segment && (child === '#' || child.startsWith('#/'))) {
            value.$ref = location + child.slice(1)
          }
        } else if (keyword === '$anchor' && typeof child === 'string') {
          const renamed = anchorRenames.get(child)
          if (renamed) {
            value.$anchor = renamed
          }
        } else if (SCHEMA_MAP_KEYWORDS.has(keyword) && isObject(child)) {
          Object.values(child).forEach(item => rewrite(item, renames))
        } else if (!VALUE_KEYWORDS.has(keyword)) {
          rewrite(child, renames)
        }
      }
    }
    return value
  }

  const names = Object.keys(definitions)
  const reused = new Set(names.filter(name => Object.hasOwn(target, name)))
  let renames: Map<string, string>
  let resolved: Record<string, Record<string, unknown>>
  for (;;) {
    renames = new Map()
    const taken = new Set(Object.keys(target))
    for (const name of names) {
      if (reused.has(name) || !taken.has(name)) {
        renames.set(name, name)
        taken.add(name)
      }
    }
    for (const name of names) {
      let id = renames.get(name)
      for (let index = 1; !id; index++) {
        id = taken.has(`${name}_${index}`) ? undefined : `${name}_${index}`
      }
      renames.set(name, id)
      taken.add(id)
    }
    resolved = Object.fromEntries(names.map(name => [name, rewrite(structuredClone(definitions[name]), renames)])) as typeof resolved
    const conflicting = [...reused].filter(name => !isDeepStrictEqual(target[name], resolved[name]))
    if (!conflicting.length) {
      break
    }
    for (const name of conflicting) {
      reused.delete(name)
    }
  }
  rewrite(rest, renames)
  for (const name of names) {
    if (!reused.has(name)) {
      setOwn(target, renames.get(name)!, resolved[name])
    }
  }
  if (!Object.keys(target).length) {
    delete root.$defs
  }
  return rest
}

/**
 * Rename the `$anchor`s of `json` that `root` already uses, so that entries combined into one
 * schema do not end up declaring the same anchor twice. `coalesced` is an anchor whose
 * declaration the merge replaces rather than duplicates.
 */
function uniqueAnchors (root: NuxtJSONSchema, json: Record<string, unknown>, coalesced?: string): Map<string, string> {
  const taken = new Set<string>()
  eachAnchor(root, name => taken.add(name))
  const renames = new Map<string, string>()
  eachAnchor(json, (name) => {
    if (renames.has(name) || name === coalesced) {
      return
    }
    let id = name
    for (let index = 1; taken.has(id); index++) {
      id = `${name}_${index}`
    }
    taken.add(id)
    if (id !== name) {
      renames.set(name, id)
    }
  })
  return renames
}

function eachAnchor (value: unknown, onAnchor: (name: string) => void): void {
  if (Array.isArray(value)) {
    value.forEach(item => eachAnchor(item, onAnchor))
  } else if (isObject(value)) {
    for (const [keyword, child] of Object.entries(value)) {
      if (keyword === '$anchor' && typeof child === 'string') {
        onAnchor(child)
      } else if (SCHEMA_MAP_KEYWORDS.has(keyword) && isObject(child)) {
        Object.values(child).forEach(item => eachAnchor(item, onAnchor))
      } else if (!VALUE_KEYWORDS.has(keyword)) {
        eachAnchor(child, onAnchor)
      }
    }
  }
}

function withMissingKeys (first: Record<string, unknown>, second: Record<string, unknown>) {
  const result = { ...first }
  for (const key of Object.keys(second)) {
    if (!Object.hasOwn(result, key)) {
      setOwn(result, key, second[key])
    }
  }
  return result
}

function setOwn (target: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

function isObject (value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
