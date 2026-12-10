import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeConfigSchemaNode } from '@nuxt/schema/internal'

import { checkAppConfig } from '../src/runtime/server/runtime-config'
import { runtimeConfigDiagnostics } from '../src/runtime/server/runtime-config/diagnostics'

describe('checkAppConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('warns about values that do not match their schema', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    const config = { theme: { primary: 'blue', dark: 'yes' }, size: 789, links: [], render: () => 'ok' }
    checkAppConfig(
      config,
      { p: { theme: { p: { primary: 's', dark: 'b' } }, size: { e: [123, 456] }, links: { a: 's' }, site: { p: { name: 's' }, r: ['name'] } }, r: ['site'] },
      {},
    )
    expect(report).toHaveBeenCalledWith({
      issues: [
        '`theme.dark` must be boolean, but received "yes".',
        '`size` must be 123 | 456, but received 789.',
        '`site.name` is required.',
      ].join('\n  - '),
    })
    expect(config).toEqual({ theme: { primary: 'blue', dark: 'yes' }, size: 789, links: [], render: expect.any(Function) })
  })

  it('skips values that have already been reported', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig(
      { size: 789, links: ['a', 1], mode: { a: 1, b: 2 }, theme: { dark: 'yes' } },
      { p: { size: { e: [123, 456] }, links: { a: 's' }, mode: 's', theme: { p: { dark: 'b' } } } },
      { 'size': 789, 'links': ['a', 1], 'mode': { b: 2, a: 1 }, 'theme.dark': 'yes' },
    )
    expect(report).not.toHaveBeenCalled()
  })

  it('checks objects with functions against a union of objects', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    const card: RuntimeConfigSchemaNode = { o: [{ p: { kind: { e: ['a'] }, render: '*' }, r: ['kind'] }, { p: { kind: { e: ['b'] }, size: 'n' }, r: ['kind', 'size'] }] }
    checkAppConfig({ card: { kind: 'a', render: () => 'ok' }, other: { kind: 'b', render: () => 'ok' } }, { p: { card, other: card } }, {})
    expect(report).toHaveBeenCalledWith({ issues: '`other.kind` must be "a", but received "b".' })
  })

  it('accepts an empty string for a required string', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig({ title: '' }, { p: { title: 's', name: 's' }, r: ['title', 'name'] }, {})
    expect(report).toHaveBeenCalledWith({ issues: '`name` is required.' })
  })

  it('accepts an object that matches a member of a union other than its object schemas', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    const card: RuntimeConfigSchemaNode = { o: [{ e: [{ kind: 'b' }] }, { p: { kind: { e: ['a'] } }, r: ['kind'] }] }
    checkAppConfig({ card: { kind: 'b' }, other: { kind: 'c' } }, { p: { card, other: card } }, {})
    expect(report).toHaveBeenCalledWith({ issues: '`other.kind` must be "a", but received "c".' })
  })

  it('describes functions and bigints that do not match their schema', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig({ render: () => 'ok', size: 1n }, { p: { render: 's', size: 'n' } }, { size: '1' })
    expect(report).toHaveBeenCalledWith({
      issues: [
        '`render` must be string, but received a function.',
        '`size` must be number, but received 1n.',
      ].join('\n  - '),
    })
  })

  it('rejects values outside an enum that cannot be serialised', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig({ size: 1n, count: Number.NaN, theme: { size: 1n } }, { p: { size: { e: [1, '1'] }, count: { e: [null] }, theme: { e: [{ size: 1 }] } } }, {})
    expect(report).toHaveBeenCalledWith({
      issues: [
        '`size` must be 1 | "1", but received 1n.',
        '`count` must be null, but received NaN.',
        '`theme` must be {"size":1}, but received an object.',
      ].join('\n  - '),
    })
  })

  it('accepts an object enum member whatever the order of its keys', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig({ theme: { mode: 'a', size: 1 }, other: { mode: 'a', size: 2 } }, { p: { theme: { e: [{ size: 1, mode: 'a' }] }, other: { e: [{ size: 1, mode: 'a' }] } } }, {})
    expect(report).toHaveBeenCalledWith({ issues: '`other` must be {"size":1,"mode":"a"}, but received an object.' })
  })

  it('does not match an object against a string enum member', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    const card: RuntimeConfigSchemaNode = { o: [{ e: ['1970-01-01T00:00:00.000Z'] }, { p: { kind: { e: ['s'] } }, r: ['kind'] }] }
    checkAppConfig({ card: new Date(0) }, { p: { card } }, {})
    expect(report).toHaveBeenCalledWith({ issues: '`card.kind` is required.' })
  })

  it('reports values that differ from the reported ones', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig(
      { count: Number.NaN, date: new Date(0), links: [1, 2], mode: { a: 1 }, size: 789, theme: { dark: 'yes' } },
      { p: { count: { o: ['n', 'z'] }, date: 's', links: { a: 's' }, mode: 's', size: { e: [123, 456] }, theme: { p: { dark: 'b' } } } },
      { 'count': null, 'date': {}, 'links': [1], 'mode': { a: 1, b: 2 }, 'size': '789', 'dark': 'yes' },
    )
    expect(report).toHaveBeenCalledWith({
      issues: [
        '`count` must be number | null, but received NaN.',
        '`date` must be string, but received an object.',
        '`links` must be array, but received an array.',
        '`mode` must be string, but received an object.',
        '`size` must be 123 | 456, but received 789.',
        '`theme.dark` must be boolean, but received "yes".',
      ].join('\n  - '),
    })
  })
})
