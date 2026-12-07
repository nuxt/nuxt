import { afterEach, describe, expect, it, vi } from 'vitest'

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
    checkAppConfig({ size: 789, theme: { dark: 'yes' } }, { p: { size: { e: [123, 456] }, theme: { p: { dark: 'b' } } } }, { 'size': 789, 'theme.dark': 'yes' })
    expect(report).not.toHaveBeenCalled()
  })

  it('reports values that differ from the reported ones', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8024').mockImplementation(() => ({}) as any)
    checkAppConfig({ count: Number.NaN, size: 789, theme: { dark: 'yes' } }, { p: { count: { o: ['n', 'z'] }, size: { e: [123, 456] }, theme: { p: { dark: 'b' } } } }, { 'count': null, 'size': '789', 'dark': 'yes' })
    expect(report).toHaveBeenCalledWith({
      issues: [
        '`count` must be number | null, but received null.',
        '`size` must be 123 | 456, but received 789.',
        '`theme.dark` must be boolean, but received "yes".',
      ].join('\n  - '),
    })
  })
})
