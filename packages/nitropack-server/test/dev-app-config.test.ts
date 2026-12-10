import { describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import type { NitroApp } from 'nitropack/types'

import { getAppConfigSchemaModule } from '../src/runtime-config.ts'

vi.mock('#internal/nuxt/app-config', () => ({ default: { theme: { dark: 'yes' } } }))
vi.mock('#internal/nuxt/app-config-schema', () => ({ default: { p: { theme: { p: { dark: 'b' } } } }, reported: { 'theme.dark': 'no' } }))
vi.mock('nuxt/internal/runtime-config', () => ({ checkAppConfig: vi.fn() }))

describe('dev app config check', () => {
  it('describes the app config schemas and the serialisable values reported as invalid', () => {
    const nuxt = {
      options: {
        appConfig: { theme: { dark: 'no', size: 1n, render: () => 'ok' }, plain: true },
        _appConfigSchemas: [{ path: ['theme'], node: { p: { dark: 'b', size: 's', render: 's' } }, required: false, json: {}, invalid: { 'theme.dark': 'no', 'theme.size': 1n, 'theme.render': () => 'ok' } }],
      },
    } as unknown as Nuxt
    expect(getAppConfigSchemaModule(nuxt)).toBe([
      'export default {"p":{"theme":{"p":{"dark":"b","size":"s","render":"s"}}}}',
      'export const reported = {"theme.dark":"no"}',
    ].join('\n'))
  })

  it('checks the app config of the server against its schemas', async () => {
    const { checkAppConfig } = await import('nuxt/internal/runtime-config')
    const { default: plugin } = await import('../src/runtime/plugins/dev-app-config.ts')
    ;(plugin as (app: NitroApp) => void)({} as NitroApp)
    expect(checkAppConfig).toHaveBeenCalledWith({ theme: { dark: 'yes' } }, { p: { theme: { p: { dark: 'b' } } } }, { 'theme.dark': 'no' })
  })
})
