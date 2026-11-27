import { afterAll, describe, expect, it, vi } from 'vitest'
import type { NuxtConfig } from '@nuxt/schema'

import { resolveNuxtOptions } from '../src/config/index.ts'
import { cases, removeTmp, rootDir, tmp } from './config/options-cases.ts'

afterAll(removeTmp)

function resolveOptions (config: NuxtConfig) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const options = resolveNuxtOptions({ rootDir, workspaceDir: rootDir, dev: false, test: false, ...config })
    const diagnostics = [...warn.mock.calls, ...error.mock.calls]
      .flatMap(call => String(call[0]).match(/NUXT_[A-Z]\d+/g) ?? [])
    return { options: normalise(options), diagnostics }
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
}

const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/

function normalise (value: unknown): unknown {
  if (typeof value === 'string') {
    return UUID_RE.test(value) ? '<uuid>' : value.replaceAll(tmp, '<tmp>')
  }
  if (typeof value === 'function') {
    return `[Function ${value.name || 'anonymous'}]`
  }
  if (Array.isArray(value)) {
    return value.map(normalise)
  }
  if (value && typeof value === 'object' && isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).map(([key, entry]) => [key, normalise(entry)]))
  }
  return value
}

function isPlainObject (value: object) {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function flatten (value: unknown, path = '', out: Record<string, unknown> = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
    for (const [key, entry] of Object.entries(value)) {
      flatten(entry, path ? `${path}.${key}` : key, out)
    }
  } else {
    out[path] = value
  }
  return out
}

/** The entries of `options` that differ from `baseline`, keyed by path. */
function diff (baseline: unknown, options: unknown) {
  const before = flatten(baseline)
  const after = flatten(options)
  const changes: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(key in after)) {
      changes[key] = '<removed>'
    } else if (JSON.stringify(before[key]) !== JSON.stringify(after[key]) || !(key in before)) {
      changes[key] = after[key]
    }
  }
  return changes
}

describe('options resolution', () => {
  const baseline = resolveOptions({})

  it('resolves defaults', () => {
    expect(baseline).toMatchSnapshot()
  })

  it.each(Object.entries(cases))('resolves %s', (_name, config) => {
    const { options, diagnostics } = resolveOptions(config)
    expect({ changes: diff(baseline.options, options), diagnostics }).toMatchSnapshot()
  })
})
