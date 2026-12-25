import process from 'node:process'
import destr from 'destr'
import { defu } from 'defu'
import { klona } from 'klona'
import { snakeCase } from 'scule'
import type { NitroConfig, Nuxt } from '@nuxt/schema'
import type { AppConfigSchemaEntry, RuntimeConfigSchemaEntry, RuntimeConfigSchemaNode, RuntimeConfigSchemaObject } from '@nuxt/schema/internal'

import { applyRuntimeConfigSchema, toEnvKey } from '../../../nuxt/src/runtime/server/runtime-config/schema.ts'
import type { RuntimeConfigIssue } from '../../../nuxt/src/runtime/server/runtime-config/schema.ts'
import { resolveAppBaseURL } from './base-url.ts'
import { readNuxtVersion } from '../compatibility.ts'
import { configDiagnostics } from '../diagnostics/config.ts'

type JSONSchema = Record<string, unknown>

// `@nuxt/schema` 4 does not export the Standard Schema types, and `packages/kit/src` is mirrored as is to 4.x.
type RuntimeConfigSchemaResult =
  | { readonly value: unknown, readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ readonly message: string, readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined }> }

interface RuntimeConfigSchema {
  readonly '~standard': {
    readonly validate: (value: unknown) => RuntimeConfigSchemaResult | Promise<RuntimeConfigSchemaResult>
    readonly jsonSchema: {
      readonly input: (options: { readonly target: 'draft-2020-12' | (string & {}) }) => Record<string, unknown>
      readonly output: (options: { readonly target: 'draft-2020-12' | (string & {}) }) => Record<string, unknown>
    }
  }
}

/** A schema merged with a plain value from a layer with higher priority, which becomes its default. */
const DEFAULT_KEY = '~nuxtRuntimeConfigDefault'

interface SchemaWithDefault {
  [DEFAULT_KEY]: unknown
  schema: RuntimeConfigSchema
}

export function isRuntimeConfigSchema (value: unknown): value is RuntimeConfigSchema {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && '~standard' in value
}

function isSchemaWithDefault (value: unknown): value is SchemaWithDefault {
  return isPlainObject(value) && DEFAULT_KEY in value
}

/** The `nuxt.config` key that holds a value with schemas. */
export type ConfigSchemaRoot = 'runtimeConfig' | 'appConfig'

/**
 * Merge two layers' values for a key within `runtimeConfig` or `appConfig` when either is a schema, for the
 * merger that combines layers. A schema in the higher-priority layer replaces the lower one;
 * a plain value in the higher-priority layer becomes the default of a schema below it.
 *
 * Returns `undefined` when neither value is a schema.
 */
export function mergeRuntimeConfigSchemas (higher: unknown, lower: unknown): unknown {
  if (isRuntimeConfigSchema(higher)) {
    return higher
  }
  if (isSchemaWithDefault(higher)) {
    const lowerValue = isRuntimeConfigSchema(lower) ? undefined : isSchemaWithDefault(lower) ? lower[DEFAULT_KEY] : lower
    return { ...higher, [DEFAULT_KEY]: mergeDefaults(higher[DEFAULT_KEY], lowerValue) }
  }
  if (isRuntimeConfigSchema(lower)) {
    return { schema: lower, [DEFAULT_KEY]: higher } satisfies SchemaWithDefault
  }
  if (isSchemaWithDefault(lower)) {
    return { ...lower, [DEFAULT_KEY]: mergeDefaults(higher, lower[DEFAULT_KEY]) }
  }
}

function mergeDefaults (higher: unknown, lower: unknown): unknown {
  return isPlainRecord(higher) && isPlainRecord(lower) ? defu(higher, lower) : higher ?? lower
}

/**
 * Apply the values a schema defaults to a configured value. A configured array replaces the array
 * of the schema rather than being combined with it.
 */
function applySchemaDefaults (value: unknown, defaults: unknown): unknown {
  if (!isPlainRecord(value) || !isPlainRecord(defaults)) {
    return value ?? defaults
  }
  const merged: Record<string, unknown> = { ...defaults }
  for (const [key, item] of Object.entries(value)) {
    merged[key] = applySchemaDefaults(item, defaults[key])
  }
  return merged
}

function pruneRequired (node: RuntimeConfigSchemaNode, value: unknown): void {
  if (typeof node !== 'object') {
    return
  }
  if ('o' in node) {
    for (const member of node.o) {
      pruneRequired(member, value)
    }
    return
  }
  if ('a' in node || 'e' in node) {
    return
  }
  const defaults = node.d
  const values = isPlainObject(value) ? value : undefined
  const fallbacks = isPlainObject(defaults) ? defaults : undefined
  if (node.r) {
    const required = node.r.filter(key => values?.[key] === undefined && fallbacks?.[key] === undefined)
    if (required.length) {
      node.r = required
    } else {
      delete node.r
    }
  }
  for (const key in node.p) {
    pruneRequired(node.p[key]!, mergeDefaults(values?.[key], fallbacks?.[key]))
  }
}

/**
 * Replace each schema within `runtimeConfig` with its default value, returning the plain
 * config alongside the schemas and the paths they were declared at.
 */
export function extractRuntimeConfigSchemas (runtimeConfig: unknown): { config: unknown, entries: RuntimeConfigSchemaEntry[] } {
  return extractConfigSchemas(runtimeConfig, 'runtimeConfig')
}

/**
 * Replace each schema within `appConfig` with its default value, returning the plain config
 * alongside the schemas, their JSON Schemas and the paths they were declared at.
 */
export function extractAppConfigSchemas (appConfig: unknown): { config: unknown, entries: AppConfigSchemaEntry[] } {
  return extractConfigSchemas(appConfig, 'appConfig') as { config: unknown, entries: AppConfigSchemaEntry[] }
}

function extractConfigSchemas (value: unknown, root: ConfigSchemaRoot): { config: unknown, entries: RuntimeConfigSchemaEntry[] } {
  const entries: RuntimeConfigSchemaEntry[] = []
  const config = extract(value, [], (schema, path, configured) => {
    const compiled = compileRuntimeConfigSchema(schema, path, root)
    if (!path.length && !isObjectNode(compiled.node)) {
      throw configDiagnostics.NUXT_B5031({ path: root, error: `a schema for the whole ${root === 'appConfig' ? 'app' : 'runtime'} config must describe a single object` }, { method: 'error' })
    }
    const resolved = applySchemaDefaults(configured, compiled.value)
    pruneRequired(compiled.node, resolved)
    const entry = createEntry(schema, path, root, compiled, resolved)
    if (root === 'appConfig' && configured !== undefined) {
      warnInvalidAppConfig(entry as AppConfigSchemaEntry, schema, resolved, entries)
    }
    entries.push(entry)
    return resolved
  })
  return { config, entries }
}

function createEntry (schema: RuntimeConfigSchema, path: string[], root: ConfigSchemaRoot, compiled: CompiledSchema, resolved: unknown, module?: boolean): RuntimeConfigSchemaEntry {
  const entry: RuntimeConfigSchemaEntry = { path, node: compiled.node, required: resolved === undefined && compiled.required }
  if (module) {
    entry.module = true
  }
  if (root === 'appConfig') {
    (entry as AppConfigSchemaEntry).json = compileInputJSONSchema(schema, path, root)
  }
  return entry
}

/**
 * Warn about each value set for an app config schema that the schema rejects. Missing values are
 * not reported, as an `app.config` file can still provide them, and neither are values within or
 * containing a path that one of `entries` declares a nested schema for. The reported values are
 * recorded on `entry`.
 */
function warnInvalidAppConfig (entry: AppConfigSchemaEntry, schema: RuntimeConfigSchema, value: unknown, entries: RuntimeConfigSchemaEntry[]): void {
  const result = schema['~standard'].validate(value)
  if (result instanceof Promise || !result.issues) {
    return
  }
  const path = entry.path
  const invalid: Record<string, unknown> = {}
  const overridden = entries.filter(entry => entry.path.length > path.length && path.every((key, i) => key === entry.path[i])).map(entry => entry.path)
  const issues: string[] = []
  for (const issue of result.issues) {
    const issuePath = (issue.path ?? []).map(segment => String(typeof segment === 'object' ? segment.key : segment))
    let received: unknown = value
    let objectPath: string[] = []
    let objectValue: unknown = value
    for (const [i, key] of issuePath.entries()) {
      if (objectPath.length === i && isPlainObject(received)) {
        objectPath = issuePath.slice(0, i + 1)
        objectValue = received[key]
      }
      received = received !== null && typeof received === 'object' ? (received as Record<string, unknown>)[key] : undefined
    }
    const fullPath = [...path, ...issuePath]
    if (received !== undefined && !overridden.some(other => isPathPrefix(other, fullPath) || isPathPrefix(fullPath, other))) {
      issues.push(`\`${['appConfig', ...fullPath].join('.')}\`: ${issue.message}`)
      invalid[[...path, ...objectPath].join('.')] = objectValue
    }
  }
  if (issues.length) {
    entry.invalid = invalid
    configDiagnostics.NUXT_B5048({ issues: issues.join('\n  - ') })
  }
}

function isPathPrefix (prefix: string[], path: string[]): boolean {
  return prefix.length <= path.length && prefix.every((key, i) => key === path[i])
}

function compileInputJSONSchema (schema: RuntimeConfigSchema, path: string[], root: ConfigSchemaRoot): Record<string, unknown> {
  try {
    const { $schema: _, ...json } = schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
    return json
  } catch (error) {
    throw configDiagnostics.NUXT_B5031({ path: [root, ...path].join('.'), error: error instanceof Error ? error.message : undefined, cause: error }, { method: 'error' })
  }
}

/**
 * Replace each schema within `update`, a runtime config or app config update from a module, with
 * its default value, and register it in `entries`. A value already in `current` becomes the
 * default of the schema, and a schema declared in `nuxt.config` at the same path takes precedence.
 */
export function extractModuleRuntimeConfigSchemas (update: Record<string, unknown>, current: Record<string, unknown>, entries: RuntimeConfigSchemaEntry[], root: ConfigSchemaRoot = 'runtimeConfig'): Record<string, unknown> {
  return extract(update, [], (schema, path) => {
    const existing = getAt(current, path)
    const index = entries.findIndex(entry => entry.path.length === path.length && entry.path.every((key, i) => key === path[i]))
    if (index !== -1 && !entries[index]!.module) {
      return existing
    }
    const compiled = compileRuntimeConfigSchema(schema, path, root)
    const resolved = applySchemaDefaults(existing, compiled.value)
    pruneRequired(compiled.node, resolved)
    const entry = createEntry(schema, path, root, compiled, resolved, true)
    if (root === 'appConfig' && existing !== undefined) {
      warnInvalidAppConfig(entry as AppConfigSchemaEntry, schema, resolved, entries)
    }
    if (index === -1) {
      entries.push(entry)
    } else {
      configDiagnostics.NUXT_B5034({ path: [root, ...path].join('.') })
      entries[index] = entry
    }
    return resolved
  }) as Record<string, unknown>
}

/**
 * Replace each schema within `update` with its default value, for a version of Nuxt without
 * runtime config or app config schemas. A value already in `current` becomes the default of the
 * schema. In runtime config, required values without a default become empty strings, so
 * environment variables can still override them.
 */
export function stripRuntimeConfigSchemas (update: Record<string, unknown>, current: Record<string, unknown>, root: ConfigSchemaRoot = 'runtimeConfig'): Record<string, unknown> {
  return extract(update, [], (schema, path) => {
    const compiled = compileRuntimeConfigSchema(schema, path, root)
    const resolved = applySchemaDefaults(getAt(current, path), compiled.value)
    return root === 'appConfig' || (resolved === undefined && !compiled.required) ? resolved : fillRequired(resolved, compiled.node)
  }) as Record<string, unknown>
}

function fillRequired (value: unknown, node: RuntimeConfigSchemaNode | undefined): unknown {
  const object = typeof node === 'object' && 'p' in node ? node : undefined
  if (value === undefined) {
    return object ? fillRequired({}, object) : ''
  }
  if (!object || !isPlainObject(value)) {
    return value
  }
  const result = { ...value }
  for (const key of object.r ?? []) {
    result[key] = fillRequired(result[key], object.p[key])
  }
  return result
}

/** Find the path of the first schema within `runtimeConfig` or `appConfig`, if any. */
export function findRuntimeConfigSchema (value: unknown, path: string[] = []): string[] | undefined {
  if (isRuntimeConfigSchema(value)) {
    return path
  }
  if (isPlainRecord(value)) {
    for (const key of Object.keys(value)) {
      const found = findRuntimeConfigSchema(value[key], [...path, key])
      if (found) {
        return found
      }
    }
  }
}

/**
 * Find the paths of every schema in a config.
 */
export function findRuntimeConfigSchemaPaths (value: unknown): string[][] {
  const paths: string[][] = []
  extract(value, [], (schema, path) => {
    paths.push(path)
    return schema
  })
  return paths
}

/**
 * Set the values resolved for schemas in `target`, replacing the result of merging them with the
 * config they were resolved against.
 */
export function assignRuntimeConfigSchemaValues (target: Record<string, unknown>, resolved: Record<string, unknown>, paths: string[][]): void {
  for (const path of paths) {
    const value = getAt(resolved, path)
    const parent = getAt(target, path.slice(0, -1))
    const key = path.at(-1)
    if (value === undefined || !isPlainObject(parent)) {
      continue
    }
    if (key === undefined) {
      Object.assign(parent, value)
    } else {
      parent[key] = mergeResolvedValue(parent[key], value)
    }
  }
}

/**
 * Merge a resolved schema value into the value it replaces. Keys only the target has are kept,
 * so keys another source added to the same object are not dropped. Arrays and `null` are
 * replaced rather than merged.
 */
function mergeResolvedValue (existing: unknown, resolved: unknown): unknown {
  if (!isPlainRecord(existing) || !isPlainRecord(resolved)) {
    return resolved
  }
  const merged: Record<string, unknown> = { ...existing }
  for (const [key, value] of Object.entries(resolved)) {
    if (value !== undefined) {
      merged[key] = mergeResolvedValue(existing[key], value)
    }
  }
  return merged
}

type SchemaHandler = (schema: RuntimeConfigSchema, path: string[], configured: unknown) => unknown

function extract (value: unknown, path: string[], onSchema: SchemaHandler): unknown {
  if (isRuntimeConfigSchema(value) || isSchemaWithDefault(value)) {
    const schema = isRuntimeConfigSchema(value) ? value : value.schema
    const configured = isSchemaWithDefault(value) ? extract(value[DEFAULT_KEY], path, onSchema) : undefined
    return onSchema(schema, path, configured)
  }
  if (!isPlainRecord(value)) {
    return value
  }
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    const child = extract(value[key], [...path, key], onSchema)
    if (child !== undefined || !(isRuntimeConfigSchema(value[key]) || isSchemaWithDefault(value[key]))) {
      result[key] = child
    }
  }
  return result
}

function getAt (value: unknown, path: string[]): unknown {
  for (const key of path) {
    value = isPlainObject(value) ? value[key] : undefined
  }
  return value
}

/**
 * Restore `null` defaults of schemas within a resolved `runtimeConfig`, where empty values
 * are otherwise replaced with empty strings or dropped.
 */
export function restoreRuntimeConfigSchemaNulls (target: Record<string, unknown>, config: unknown, entries: RuntimeConfigSchemaEntry[]): void {
  for (const { path } of entries) {
    let source = config
    let parent: unknown = target
    for (const key of path.slice(0, -1)) {
      source = isPlainObject(source) ? source[key] : undefined
      parent = isPlainObject(parent) ? parent[key] : undefined
    }
    const key = path.at(-1)
    if (key !== undefined && isPlainObject(source) && isPlainObject(parent)) {
      restoreNulls(parent, { [key]: source[key] })
    } else if (key === undefined) {
      restoreNulls(target, source)
    }
  }
}

function restoreNulls (target: Record<string, unknown>, source: unknown) {
  if (!isPlainObject(source)) {
    return
  }
  for (const key in source) {
    if (source[key] === null) {
      target[key] = null
    } else if (isPlainObject(target[key])) {
      restoreNulls(target[key], source[key])
    }
  }
}

/**
 * Convert a schema to a {@link RuntimeConfigSchemaNode}, and resolve its default value.
 */
export function compileRuntimeConfigSchema (schema: RuntimeConfigSchema, path: string[] = [], root: ConfigSchemaRoot = 'runtimeConfig'): CompiledSchema {
  const name = [root, ...path].join('.')
  const standard = schema['~standard']
  if (typeof standard.jsonSchema?.output !== 'function') {
    throw configDiagnostics.NUXT_B5031({ path: name, error: 'it does not implement Standard JSON Schema' }, { method: 'error' })
  }
  let json: JSONSchema
  try {
    json = standard.jsonSchema.output({ target: 'draft-2020-12' })
  } catch (error) {
    throw configDiagnostics.NUXT_B5031({ path: name, error: error instanceof Error ? error.message : undefined, cause: error }, { method: 'error' })
  }
  const node = toNode(json, json, new Set())

  const validate = (value: unknown) => {
    const result = standard.validate(value)
    if (result instanceof Promise) {
      result.catch(() => {})
      throw configDiagnostics.NUXT_B5031({ path: name, error: 'it validates asynchronously' }, { method: 'error' })
    }
    return result
  }
  const empty = validate(undefined)
  const optional = !empty.issues
  if (optional && (empty.value !== undefined || !isObjectNode(node))) {
    return { node, value: empty.value, required: false }
  }
  if (isObjectNode(node)) {
    const probed = probeDefault(node, json, validate)
    if (probed) {
      if (optional) {
        attachDefaults(node, probed.value)
      }
      probeOptionalDefaults(node, node, json, validate, probed, [])
    }
    if (optional || probed) {
      return { node, value: optional ? undefined : probed!.value, required: false }
    }
  }
  const value = jsonDefault(json, json)
  return { node, value, required: value === undefined }
}

interface CompiledSchema {
  node: RuntimeConfigSchemaNode
  value: unknown
  required: boolean
}

interface Probe {
  value: unknown
  input: Record<string, unknown>
  placeholders: string[][]
}

function probeOptionalDefaults (root: RuntimeConfigSchemaObject, node: RuntimeConfigSchemaObject, json: JSONSchema, validate: (value: unknown) => ValidationResult, probed: Probe, path: string[]) {
  for (const key in node.p) {
    const child = node.p[key]!
    if (!isObjectNode(child)) {
      continue
    }
    const childPath = [...path, key]
    if (getAt(probed.value, childPath) !== undefined) {
      probeOptionalDefaults(root, child, json, validate, probed, childPath)
      continue
    }
    const input = structuredClone(probed.input)
    const parent = getAt(input, path)
    if (!isPlainObject(parent)) {
      continue
    }
    parent[key] = {}
    const result = probeDefault(root, json, validate, input, [...probed.placeholders])
    if (result) {
      attachDefaults(child, getAt(result.value, childPath))
      probeOptionalDefaults(root, child, json, validate, result, childPath)
    }
  }
}

function attachDefaults (node: RuntimeConfigSchemaObject, defaults: unknown) {
  if (isPlainObject(defaults) && Object.keys(defaults).length) {
    node.d = defaults
  }
}

type ValidationResult = ReturnType<RuntimeConfigSchema['~standard']['validate']> extends infer R ? Exclude<R, Promise<unknown>> : never

/**
 * Resolve the defaults of an object schema by validating it, with placeholders for the
 * values it requires. Defaults are not always part of the JSON Schema of a schema.
 */
function probeDefault (node: RuntimeConfigSchemaObject, json: JSONSchema, validate: (value: unknown) => ValidationResult, probe: Record<string, unknown> = {}, placeholders: string[][] = []): Probe | undefined {
  for (let attempt = 0; attempt < 32; attempt++) {
    const result = validate(structuredClone(probe))
    if (!result.issues) {
      for (const path of placeholders) {
        const parent = getAt(result.value, path.slice(0, -1))
        if (isPlainObject(parent)) {
          delete parent[path.at(-1)!]
        }
      }
      return { value: result.value, input: probe, placeholders }
    }
    let filled = false
    for (const issue of result.issues) {
      const path = issue.path?.map(segment => String(typeof segment === 'object' ? segment.key : segment))
      const parent = path?.length ? getAt(probe, path.slice(0, -1)) : undefined
      const child = path && nodeAt(node, path)
      if (!path || !child || !isPlainObject(parent) || path.at(-1)! in parent) {
        return
      }
      parent[path.at(-1)!] = placeholder(child, jsonAt(json, path))
      if (typeof child !== 'object' || !('p' in child)) {
        placeholders.push(path)
      }
      filled = true
    }
    if (!filled) {
      return
    }
  }
}

function nodeAt (node: RuntimeConfigSchemaNode, path: string[]): RuntimeConfigSchemaNode | undefined {
  let current: RuntimeConfigSchemaNode | undefined = node
  for (const key of path) {
    const object: RuntimeConfigSchemaNode | undefined = typeof current === 'object' && 'o' in current ? current.o.find(member => typeof member === 'object' && 'p' in member) : current
    current = typeof object === 'object' && 'p' in object ? object.p[key] : undefined
  }
  return current
}

function jsonAt (root: JSONSchema, path: string[]): JSONSchema | undefined {
  let current: JSONSchema | undefined = root
  for (const key of path) {
    const resolved = resolveJSON(root, current)
    const members = [resolved, ...[resolved?.allOf, resolved?.anyOf, resolved?.oneOf].flatMap(list => Array.isArray(list) ? list.map(member => resolveJSON(root, member)) : [])]
    const owner = members.find(member => isPlainObject(member?.properties) && isPlainObject(member.properties[key]))
    current = owner ? (owner.properties as Record<string, JSONSchema>)[key] : undefined
  }
  return resolveJSON(root, current)
}

function resolveJSON (root: JSONSchema, schema: unknown): JSONSchema | undefined {
  for (let depth = 0; isPlainObject(schema) && typeof schema.$ref === 'string' && depth < 32; depth++) {
    schema = resolveRef(root, schema.$ref)
  }
  return isPlainObject(schema) ? schema : undefined
}

function placeholder (node: RuntimeConfigSchemaNode, schema?: JSONSchema): unknown {
  if (typeof node === 'object') {
    return 'e' in node ? node.e[0] : 'o' in node ? placeholder(node.o[0]!) : 'a' in node ? [] : {}
  }
  if (node === 's') {
    return 'a'.repeat(typeof schema?.minLength === 'number' ? schema.minLength : 0)
  }
  if (node === 'n' || node === 'i') {
    const min = typeof schema?.minimum === 'number' ? schema.minimum : typeof schema?.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + 1 : undefined
    const max = typeof schema?.maximum === 'number' ? schema.maximum : typeof schema?.exclusiveMaximum === 'number' ? schema.exclusiveMaximum - 1 : undefined
    return Math.ceil(min ?? Math.min(0, max ?? 0))
  }
  return node === 'b' ? false : null
}

function toNode (schema: unknown, root: JSONSchema, seen: Set<unknown>): RuntimeConfigSchemaNode {
  if (!isPlainObject(schema)) {
    return '*'
  }
  if (typeof schema.$ref === 'string') {
    const target = resolveRef(root, schema.$ref)
    if (!target || seen.has(target)) {
      return '*'
    }
    seen.add(target)
    const node = toNode(target, root, seen)
    seen.delete(target)
    return node
  }
  if ('const' in schema) {
    return { e: [schema.const] }
  }
  if (Array.isArray(schema.enum)) {
    return { e: schema.enum }
  }
  const variants = schema.anyOf ?? schema.oneOf
  if (Array.isArray(variants)) {
    return union(variants.map((variant) => {
      const node = toNode(variant, root, seen)
      if (isObjectNode(node)) {
        attachDefaults(node, jsonDefault(variant, root))
      }
      return node
    }))
  }
  if (Array.isArray(schema.allOf)) {
    return schema.allOf.map(member => toNode(member, root, seen)).reduce(intersect, '*')
  }
  if (Array.isArray(schema.type)) {
    return union(schema.type.map(type => toNode({ ...schema, type }, root, seen)))
  }
  switch (schema.type) {
    case 'string': return 's'
    case 'number': return 'n'
    case 'integer': return 'i'
    case 'boolean': return 'b'
    case 'null': return 'z'
    case 'array': return { a: isPlainObject(schema.items) ? toNode(schema.items, root, seen) : '*' }
  }
  if (schema.type === 'object' || isPlainObject(schema.properties)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {}
    const p: Record<string, RuntimeConfigSchemaNode> = {}
    for (const key in properties) {
      p[key] = toNode(properties[key], root, seen)
    }
    const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string' && key in p) : []
    return withRequired({ p }, required)
  }
  return '*'
}

function jsonDefault (schema: unknown, root: JSONSchema, seen = new Set<unknown>(), required = true): unknown {
  if (!isPlainObject(schema) || seen.has(schema)) {
    return
  }
  if ('default' in schema) {
    return schema.default
  }
  seen = new Set(seen).add(schema)
  if (typeof schema.$ref === 'string') {
    return jsonDefault(resolveRef(root, schema.$ref), root, seen, required)
  }
  if (isPlainObject(schema.properties)) {
    if (!required) {
      return
    }
    const requiredKeys = Array.isArray(schema.required) ? schema.required : []
    const result: Record<string, unknown> = {}
    for (const key in schema.properties) {
      const value = jsonDefault(schema.properties[key], root, seen, requiredKeys.includes(key))
      if (value !== undefined) {
        result[key] = value
      }
    }
    return result
  }
}

function resolveRef (root: JSONSchema, ref: string): JSONSchema | undefined {
  if (ref === '#') {
    return root
  }
  if (!ref.startsWith('#/')) {
    return
  }
  let target: unknown = root
  for (const segment of ref.slice(2).split('/')) {
    target = isPlainObject(target) ? target[segment.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined
  }
  return isPlainObject(target) ? target : undefined
}

/** Describe a plain runtime config value by the type of its default. */
export function inferRuntimeConfigSchema (value: unknown): RuntimeConfigSchemaNode {
  switch (typeof value) {
    case 'string': return 's'
    case 'number': return 'n'
    case 'boolean': return 'b'
  }
  if (value === null) {
    return { o: ['z', 's'] }
  }
  if (Array.isArray(value)) {
    return { a: value.length ? union(value.map(inferRuntimeConfigSchema)) : '*' }
  }
  if (isPlainRecord(value)) {
    const p: Record<string, RuntimeConfigSchemaNode> = {}
    for (const key in value) {
      p[key] = inferRuntimeConfigSchema(value[key])
    }
    return { p }
  }
  return '*'
}

/**
 * The schema of the whole runtime config: each value described by its default, apart from
 * the values declared with a schema. Without `infer`, only the declared values are described.
 */
export function getRuntimeConfigSchema (runtimeConfig: Record<string, unknown>, entries: RuntimeConfigSchemaEntry[] = [], { infer = true } = {}): RuntimeConfigSchemaObject {
  const { nitro: _nitro, ...config } = runtimeConfig
  let root: RuntimeConfigSchemaObject = infer ? inferRuntimeConfigSchema(config) as RuntimeConfigSchemaObject : { p: {} }
  for (const entry of [...entries].sort((a, b) => Number(!a.module) - Number(!b.module) || a.path.length - b.path.length)) {
    if (!entry.path.length) {
      root = isObjectNode(entry.node) ? overlay(root, entry.node) as RuntimeConfigSchemaObject : root
      continue
    }
    let parent = root
    for (const key of entry.path.slice(0, -1)) {
      const child = parent.p[key]
      parent = parent.p[key] = isObjectNode(child) ? { ...child, p: { ...child.p } } : { p: {} }
    }
    const key = entry.path.at(-1)!
    parent.p[key] = parent.p[key] ? overlay(parent.p[key], entry.node) : entry.node
    if (entry.required && !parent.r?.includes(key)) {
      parent.r = [...parent.r ?? [], key]
    } else if (!entry.required && parent.r?.includes(key)) {
      parent.r = parent.r.filter(name => name !== key)
    }
  }
  return root
}

function intersect (a: RuntimeConfigSchemaNode, b: RuntimeConfigSchemaNode): RuntimeConfigSchemaNode {
  if (isObjectNode(a) && isObjectNode(b)) {
    const p = { ...a.p }
    for (const key in b.p) {
      p[key] = p[key] ? intersect(p[key], b.p[key]!) : b.p[key]!
    }
    return withRequired({ p }, [...a.r ?? [], ...b.r ?? []])
  }
  const aEnum = typeof a === 'object' && 'e' in a ? a.e : undefined
  const bEnum = typeof b === 'object' && 'e' in b ? b.e : undefined
  if (aEnum && bEnum) {
    const serialized = new Set(bEnum.map(value => JSON.stringify(value)))
    return { e: aEnum.filter(value => serialized.has(JSON.stringify(value))) }
  }
  return aEnum || b === '*' || (a === 'i' && b === 'n') ? a : b
}

function overlay (inferred: RuntimeConfigSchemaNode, declared: RuntimeConfigSchemaNode): RuntimeConfigSchemaNode {
  if (!isObjectNode(inferred) || !isObjectNode(declared)) {
    return declared
  }
  const p = { ...inferred.p }
  for (const key in declared.p) {
    p[key] = p[key] ? overlay(p[key], declared.p[key]!) : declared.p[key]!
  }
  const required = [...(inferred.r ?? []).filter(key => !(key in declared.p)), ...declared.r ?? []]
  const d = { ...Object.fromEntries(Object.entries(inferred.d ?? {}).filter(([key]) => !(key in declared.p))), ...declared.d }
  return withRequired(Object.keys(d).length ? { p, d } : { p }, required)
}

/**
 * Render a runtime config schema as a TypeScript type. A property is optional when it has
 * neither a value in `config` nor is required.
 */
export function runtimeConfigSchemaToType (node: RuntimeConfigSchemaNode, config: unknown, indent = ''): string {
  switch (node) {
    case 's': return 'string'
    case 'n':
    case 'i': return 'number'
    case 'b': return 'boolean'
    case 'z': return 'null'
    case '*': return 'any'
  }
  if ('e' in node) {
    return node.e.map(value => value === undefined ? 'undefined' : JSON.stringify(value)).join(' | ') || 'never'
  }
  if ('o' in node) {
    return node.o.map(member => runtimeConfigSchemaToType(member, config, indent)).join(' | ')
  }
  if ('a' in node) {
    return `Array<${runtimeConfigSchemaToType(node.a, undefined, indent)}>`
  }
  const values = isPlainObject(config) ? config : {}
  const lines = Object.keys(node.p).map((key) => {
    const optional = values[key] === undefined && !node.r?.includes(key)
    return `${indent}  ${IDENTIFIER_RE.test(key) ? key : JSON.stringify(key)}${optional ? '?' : ''}: ${runtimeConfigSchemaToType(node.p[key]!, values[key], `${indent}  `)},`
  })
  return lines.length ? `{\n${lines.join('\n')}\n${indent}}` : '{}'
}

const IDENTIFIER_RE = /^[a-z_$][\w$]*$/i

function union (nodes: RuntimeConfigSchemaNode[]): RuntimeConfigSchemaNode {
  const members: RuntimeConfigSchemaNode[] = []
  const seen = new Set<string>()
  for (const node of nodes.flatMap(node => typeof node === 'object' && 'o' in node ? node.o : [node])) {
    if (node === '*') {
      return '*'
    }
    const key = JSON.stringify(node)
    if (!seen.has(key)) {
      seen.add(key)
      members.push(node)
    }
  }
  return members.length === 1 ? members[0]! : { o: members }
}

function withRequired (node: RuntimeConfigSchemaObject, required: string[]): RuntimeConfigSchemaObject {
  if (required.length) {
    node.r = [...new Set(required)]
  }
  return node
}

function isObjectNode (node: RuntimeConfigSchemaNode | undefined): node is RuntimeConfigSchemaObject {
  return typeof node === 'object' && 'p' in node
}

function isPlainObject (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPlainRecord (value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

/**
 * Apply the current environment to the runtime config, returning it alongside the values
 * that do not match their schema.
 */
export function resolveRuntimeConfig (nuxt: Nuxt): { config: Record<string, any>, issues: RuntimeConfigIssue[] } {
  const runtimeConfig = (nuxt.options.runtimeConfig ?? (nuxt.options.nitro as NitroConfig | undefined)?.runtimeConfig) as Record<string, unknown>
  const config = klona(runtimeConfig)
  const infer = (nuxt.options.future?.compatibilityVersion ?? 4) >= 5
  const legacy = Number.parseInt(readNuxtVersion(nuxt) ?? '', 10) < 5
  const options = runtimeConfigEnvOptions(nuxt, runtimeConfig, getBuildTimeRuntimeConfigPaths(nuxt), legacy)
  if (!supportsRuntimeConfigSchemas(nuxt)) {
    return { config: applyEnv(config, options), issues: [] }
  }
  const schema = getRuntimeConfigSchema(runtimeConfig, nuxt.options._runtimeConfigSchemas, { infer })
  if (options.envExpansion) {
    expandDescribedValues(config, schema)
  }
  const envSchema = options.envExpansion ? expandSchemaDefaults(schema) as RuntimeConfigSchemaObject : schema
  const issues = applyRuntimeConfigSchema(config, envSchema, legacy ? singlePrefixOptions(options, schema) : options)
  if (legacy) {
    for (const issue of issues) {
      const nitroEnv = options.prefix + issue.env.slice(options.altPrefix.length)
      if (process.env[nitroEnv] !== undefined) {
        issue.env = nitroEnv
      }
    }
  }
  if (!infer) {
    applyEnv(config, options, schema)
  }
  return { config, issues }
}

function runtimeConfigEnvOptions (nuxt: Nuxt, runtimeConfig: Record<string, unknown>, skip: string[], legacy: boolean) {
  if (!legacy) {
    return {
      env: process.env,
      prefix: 'NUXT_',
      altPrefix: 'NUXT_',
      envExpansion: false,
      skip,
    }
  }
  const nitroExperimental = (nuxt.options.nitro as { experimental?: { envExpansion?: boolean } } | undefined)?.experimental
  return {
    env: process.env,
    prefix: 'NITRO_',
    altPrefix: (runtimeConfig.nitro as { envPrefix?: string } | undefined)?.envPrefix ?? process.env.NITRO_ENV_PREFIX ?? 'NUXT_',
    envExpansion: nitroExperimental?.envExpansion ?? !!process.env.NITRO_ENV_EXPANSION,
    skip,
  }
}

/** Options that give the same values as `options` when only `altPrefix` is read, without expansion. */
function singlePrefixOptions (options: ReturnType<typeof runtimeConfigEnvOptions>, schema: RuntimeConfigSchemaObject): ReturnType<typeof runtimeConfigEnvOptions> {
  const env: Record<string, string | undefined> = {}
  for (const prefix of [options.altPrefix, options.prefix]) {
    for (const name in process.env) {
      const value = process.env[name]
      if (name.startsWith(prefix) && value !== undefined) {
        env[options.altPrefix + name.slice(prefix.length)] = value
      }
    }
  }
  if (options.envExpansion) {
    Object.assign(env, expandOverrides(env, schema, options.altPrefix))
  }
  return { ...options, env, prefix: options.altPrefix, envExpansion: false }
}

/** The environment variables that override the values `node` describes, with placeholders expanded. */
function expandOverrides (env: Record<string, string | undefined>, node: RuntimeConfigSchemaObject, prefix: string, parentKey = ''): Record<string, string> {
  const expanded: Record<string, string> = {}
  for (const key in node.p) {
    const child = node.p[key]!
    const envPath = parentKey ? `${parentKey}_${key}` : key
    const name = prefix + toEnvKey(envPath)
    const raw = env[name]
    if (raw !== undefined) {
      expanded[name] = expandOverride(raw, child)
    }
    for (const member of objectMembers(child)) {
      Object.assign(expanded, expandOverrides(env, member, prefix, envPath))
    }
  }
  return expanded
}

/**
 * Expand an environment variable. JSON is parsed first if the first member of `node` that accepts
 * it is not a string, so that it stays valid when an expanded value contains quotes.
 */
function expandOverride (raw: string, node: RuntimeConfigSchemaNode): string {
  const expanded = expandEnv(raw)
  if (expanded === raw) {
    return raw
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return expanded
  }
  const members = typeof node === 'object' && 'o' in node ? node.o : [node]
  for (const member of members) {
    if (member === 's') {
      return expanded
    }
    if (member === '*') {
      return typeof parsed === 'string' ? JSON.stringify(expandEnv(parsed)) : raw
    }
    if (typeof member === 'object' && 'a' in member && Array.isArray(parsed)) {
      return raw
    }
    if (isObjectNode(member) && isPlainRecord(parsed)) {
      for (const objectMember of objectMembers(node)) {
        expandDescribedValues(parsed, objectMember)
      }
      return JSON.stringify(parsed)
    }
  }
  return expanded
}

function objectMembers (node: RuntimeConfigSchemaNode): RuntimeConfigSchemaObject[] {
  return (typeof node === 'object' && 'o' in node ? node.o : [node]).filter(isObjectNode)
}

/** Expand the strings `node` describes. Arrays are left as they are, as they are at runtime. */
function expandDescribedValues (config: Record<string, unknown>, node: RuntimeConfigSchemaObject): void {
  for (const key in node.p) {
    const value = config[key]
    if (typeof value === 'string') {
      config[key] = expandEnv(value)
    } else if (isPlainRecord(value)) {
      for (const member of objectMembers(node.p[key]!)) {
        expandDescribedValues(value, member)
      }
    }
  }
}

/** A copy of `node` with the strings in its object defaults expanded. */
function expandSchemaDefaults (node: RuntimeConfigSchemaNode): RuntimeConfigSchemaNode {
  if (isObjectNode(node)) {
    const p = Object.fromEntries(Object.entries(node.p).map(([key, child]) => [key, expandSchemaDefaults(child)]))
    if (!node.d) {
      return { ...node, p }
    }
    const d = structuredClone(node.d)
    expandDescribedValues(d, node)
    return { ...node, p, d }
  }
  return typeof node === 'object' && 'o' in node ? { o: node.o.map(expandSchemaDefaults) } : node
}

/**
 * Merge a server builder's runtime config with Nuxt's `runtimeConfig`: keep any keys the builder
 * added or overrode, fill keys only present on Nuxt's config, and restore `null` defaults that
 * the builder coerced to `''`.
 */
export function resolveServerRuntimeConfig (nuxtConfig: Record<string, unknown> | undefined, builderConfig: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!builderConfig) {
    return klona(nuxtConfig ?? {})
  }
  const merged = klona(builderConfig)
  if (nuxtConfig) {
    fillMissingAndNulls(merged, nuxtConfig)
  }
  return merged
}

function fillMissingAndNulls (target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const key in source) {
    if (!Object.hasOwn(source, key) || key === '__proto__') {
      continue
    }
    const sourceValue = source[key]
    if (!Object.hasOwn(target, key) || target[key] === undefined) {
      target[key] = klona(sourceValue)
    } else if (sourceValue === null && target[key] === '') {
      target[key] = null
    } else if (Array.isArray(target[key]) && Array.isArray(sourceValue)) {
      restoreNestedNulls(target[key], sourceValue)
    } else if (isPlainRecord(target[key]) && isPlainRecord(sourceValue)) {
      fillMissingAndNulls(target[key], sourceValue)
    }
  }
}

/** Restore the `null` values within an array, unless its length changed and its items no longer line up. */
function restoreNestedNulls (target: unknown, source: unknown): void {
  if (Array.isArray(target) && Array.isArray(source)) {
    if (target.length !== source.length) {
      return
    }
  } else if (!isPlainRecord(target) || !isPlainRecord(source)) {
    return
  }
  const values = target as Record<string, unknown>
  for (const [key, value] of Object.entries(source)) {
    if (value === null && values[key] === '') {
      values[key] = null
    } else {
      restoreNestedNulls(values[key], value)
    }
  }
}

export function supportsRuntimeConfigSchemas (nuxt: Nuxt): nuxt is Nuxt & { options: { _runtimeConfigSchemas: NonNullable<Nuxt['options']['_runtimeConfigSchemas']> } } {
  return Array.isArray(nuxt.options._runtimeConfigSchemas)
}

/**
 * Runtime config values the build sets. An environment variable cannot change them on a running
 * server: the build output and the routes that serve it were created with the build value.
 */
export function getBuildTimeRuntimeConfigPaths (nuxt: Nuxt): string[] {
  return [
    'app.buildAssetsDir',
    'app.buildId',
    ...(!nuxt.options.experimental?.runtimeBaseURL ? ['app.baseURL'] : []),
  ]
}

/** The build id the app is built with: a pinned `runtimeConfig.app.buildId`, or the generated one. */
export function resolveBuildId (nuxt: Nuxt): string {
  return nuxt.options.runtimeConfig.app.buildId || nuxt.options.buildId
}

const SOURCE_DATE_EPOCH_RE = /^\d+$/

/**
 * When the build with the id {@link resolveBuildId} returns started, for the app manifest.
 * A `SOURCE_DATE_EPOCH` (seconds, see https://reproducible-builds.org/specs/source-date-epoch/)
 * replaces the current time, so that repeated builds of the same source give the same manifest.
 */
export function resolveBuildTimestamp (nuxt: Nuxt): number {
  nuxt._buildTimestamp ??= resolveSourceDateEpoch() ?? Date.now()
  return nuxt._buildTimestamp
}

/** The `SOURCE_DATE_EPOCH` in milliseconds, or `undefined` when it is unset or invalid. */
export function resolveSourceDateEpoch (): number | undefined {
  const value = process.env.SOURCE_DATE_EPOCH?.trim()
  if (!value || !SOURCE_DATE_EPOCH_RE.test(value)) {
    return
  }
  const timestamp = Number(value) * 1000
  return Number.isSafeInteger(timestamp) ? timestamp : undefined
}

/** The values the build gives the paths in `getBuildTimeRuntimeConfigPaths`. */
export function getBuildTimeRuntimeConfigValues (nuxt: Nuxt): Record<string, string> {
  return {
    'app.buildAssetsDir': nuxt.options.app.buildAssetsDir,
    'app.buildId': resolveBuildId(nuxt),
    ...(!nuxt.options.experimental?.runtimeBaseURL ? { 'app.baseURL': resolveAppBaseURL(nuxt.options.app.baseURL) } : {}),
  }
}

interface EnvOptions {
  prefix: string
  altPrefix: string
  envExpansion?: boolean
  skip?: readonly string[]
}

/**
 * Apply environment variables as Nitro does without runtime config schemas, casting each value
 * with `destr`. Values that `schema` describes are left as they are, and so are the values in
 * `skip`.
 */
function applyEnv (obj: Record<string, any>, opts: EnvOptions, schema?: RuntimeConfigSchemaNode, parentKey = '', parentPath = '') {
  for (const key in obj) {
    const node = typeof schema === 'object' && 'p' in schema ? schema.p[key] : undefined
    if (node && !(typeof node === 'object' && 'p' in node)) {
      continue
    }
    const subKey = parentKey ? `${parentKey}_${key}` : key
    const path = parentPath ? `${parentPath}.${key}` : key
    const envKey = snakeCase(subKey).toUpperCase()
    const envValue = opts.skip?.includes(path) ? undefined : destr(process.env[opts.prefix + envKey] ?? process.env[opts.altPrefix + envKey])
    if (isObject(obj[key])) {
      if (isObject(envValue)) {
        const described = typeof node === 'object' && 'p' in node ? node.p : {}
        const kept = Object.entries(envValue ?? {}).filter(([child]) => !Object.hasOwn(described, child) && !opts.skip?.includes(path ? `${path}.${child}` : child))
        obj[key] = { ...obj[key], ...Object.fromEntries(kept) }
        applyEnv(obj[key], opts, node, subKey, path)
      } else if (envValue === undefined) {
        applyEnv(obj[key], opts, node, subKey, path)
      } else {
        obj[key] = envValue ?? obj[key]
      }
    } else {
      obj[key] = envValue ?? obj[key]
    }
    if (opts.envExpansion && typeof obj[key] === 'string') {
      obj[key] = expandEnv(obj[key])
    }
  }
  return obj
}

const ENV_EXPANSION_RE = /\{\{([^{}]*)\}\}/g

function expandEnv (value: string): string {
  return value.replace(ENV_EXPANSION_RE, (match, name: string) => process.env[name] || match)
}

function isObject (value: unknown): value is Record<string, any> {
  return typeof value === 'object' && !Array.isArray(value)
}
