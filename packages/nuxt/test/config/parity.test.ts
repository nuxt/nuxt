import { afterAll, describe, expect, it, vi } from 'vitest'
import { applyDefaults } from 'untyped'
import { NuxtConfigSchema } from '@nuxt/schema'
import type { NuxtConfig } from '@nuxt/schema'

import { resolveLayerOptions, resolveNuxtOptions } from '../../src/config/index.ts'
import { cases, removeTmp, rootDir } from './options-cases.ts'

afterAll(removeTmp)

const base = { rootDir, workspaceDir: rootDir, dev: false, test: false } satisfies NuxtConfig

const LAYER_KEYS = ['srcDir', 'rootDir', 'serverDir', 'dir']
const layerSchema = Object.fromEntries(LAYER_KEYS.map(key => [key, NuxtConfigSchema[key]]))

/** A copy of the plain objects and arrays of `value`, as `NuxtConfigSchema` writes into its input. */
function clone<T> (value: T): T {
  if (Array.isArray(value)) {
    return value.map(clone) as T
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)])) as T
  }
  return value
}

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/

/** `value` in a form `toEqual` can compare, with each function replaced by its source. */
function comparable (value: unknown, ancestors: unknown[] = []): unknown {
  if (typeof value === 'string') {
    return UUID_RE.test(value) ? '<uuid>' : value
  }
  if (typeof value === 'function') {
    return `[Function ${value.name}: ${value.toString()}]`
  }
  if (value instanceof RegExp) {
    return `[RegExp ${value}]`
  }
  if (!value || typeof value !== 'object' || ancestors.includes(value)) {
    return value
  }
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .map(([key, entry]) => [key, comparable(entry, [...ancestors, value])])
  return {
    '<type>': Array.isArray(value) ? 'array' : Object.getPrototypeOf(value)?.constructor?.name ?? 'null',
    ...Object.fromEntries(entries),
  }
}

type Outcome = { value: unknown, keys: string[], codes: string[] } | { error: string }

function capture (fn: () => unknown): Promise<Outcome> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const codes = () => [...warn.mock.calls, ...error.mock.calls].flatMap(call => String(call[0]).match(/NUXT_[A-Z]\d+/g) ?? []).sort()
  return Promise.resolve()
    .then(fn)
    .then(value => ({
      value: comparable(value),
      keys: value && typeof value === 'object' ? Object.keys(value).sort() : [],
      codes: codes(),
    }), (err: Error) => ({ error: err.name }))
    .finally(() => {
      warn.mockRestore()
      error.mockRestore()
    })
}

/**
 * Both resolvers produce the same options and the same diagnostics, apart from `NUXT_B5041`
 * warnings, which only `resolveNuxtOptions` reports. Inputs that `NuxtConfigSchema` fails to
 * resolve are skipped.
 *
 * The top-level keys are compared as well as their values: `comparable` drops `undefined`
 * entries, so a key that `NuxtConfigSchema` resolves to `undefined` is invisible in the value
 * comparison, even though it is still a key on `nuxt.options`.
 */
async function expectParity (config: NuxtConfig, resolve: (config: NuxtConfig) => unknown, schema: Record<string, any>) {
  const expected = await capture(() => applyDefaults(schema, clone(config) as never))
  if ('error' in expected) {
    return false
  }
  const actual = await capture(() => resolve(config))
  expect('value' in actual ? actual.value : actual).toEqual(expected.value)
  if ('keys' in actual) {
    expect(actual.keys).toEqual(expected.keys)
  }
  if ('codes' in actual) {
    expect(actual.codes.filter(code => code !== 'NUXT_B5041')).toEqual(expected.codes)
  }
  return true
}

/** Every path `NuxtConfigSchema` resolves, from the top-level keys down to the leaves. */
function collectPaths (value: unknown, path: string[] = [], paths: string[][] = []) {
  if (path.length) {
    paths.push(path)
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype) {
    for (const key in value) {
      collectPaths((value as Record<string, unknown>)[key], [...path, key], paths)
    }
  }
  return paths
}

function withValue (path: string[], value: unknown): NuxtConfig {
  return path.reduceRight<unknown>((child, key) => ({ [key]: child }), value) as NuxtConfig
}

const INVALID_VALUES: Array<[name: string, value: () => unknown]> = [
  ['null', () => null],
  ['true', () => true],
  ['false', () => false],
  ['0', () => 0],
  ['1', () => 1],
  ['an empty string', () => ''],
  ['a string', () => 'value'],
  ['an empty array', () => []],
  ['an array', () => ['value']],
  ['an empty object', () => ({})],
  ['an object', () => ({ value: true })],
  ['a function', () => function value () {}],
]

describe('resolveNuxtOptions', () => {
  it.each(Object.entries(cases))('resolves %s as `NuxtConfigSchema` does', async (_name, config) => {
    expect(await expectParity({ ...base, ...config }, resolveNuxtOptions, NuxtConfigSchema)).toBe(true)
  })

  it('resolves each option set to an invalid value as `NuxtConfigSchema` does', async () => {
    const defaults = await applyDefaults(NuxtConfigSchema, clone(base) as never)
    const paths = collectPaths(defaults).filter(path => !['rootDir', 'workspaceDir'].includes(path[0]!))
    let compared = 0
    const differences: string[] = []
    for (const path of paths) {
      for (const [name, value] of INVALID_VALUES) {
        const config = { ...base, ...withValue(path, value()) }
        try {
          compared += Number(await expectParity(config, resolveNuxtOptions, NuxtConfigSchema))
        } catch {
          differences.push(`\`${path.join('.')}\` set to ${name}`)
        }
      }
    }
    expect(differences).toEqual([])
    expect(compared).toBeGreaterThan(paths.length * INVALID_VALUES.length * 0.9)
  }, 120_000)
})

describe('resolveLayerOptions', () => {
  const layerCases: Record<string, NuxtConfig> = {
    'no options': {},
    'custom directories': { srcDir: 'src', serverDir: 'api', dir: { app: 'client', pages: 'routes', public: 'static', modules: 'mods', shared: 'common' } },
    'other options': { ssr: false, modules: ['a'], dir: { pages: 'routes' } },
    'invalid directories': { srcDir: 1 as never, dir: 'dir' as never },
    'invalid nested directories': { dir: { pages: ['pages'] as never, app: false as never, public: 1 as never } },
  }

  it.each(Object.entries(layerCases))('resolves %s as `NuxtConfigSchema` does', async (_name, config) => {
    expect(await expectParity({ rootDir, ...config }, resolveLayerOptions, layerSchema)).toBe(true)
  })
})
