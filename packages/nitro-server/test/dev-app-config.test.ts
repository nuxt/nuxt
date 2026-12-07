import { describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { getAppConfigSchemaModule } from '../src/runtime-config.ts'

vi.mock('nitro', () => ({ definePlugin: (plugin: () => void) => plugin }))
vi.mock('#internal/nuxt/app-config', () => ({ default: { theme: { dark: 'yes' } } }))
vi.mock('#internal/nuxt/app-config-schema', () => ({ default: { p: { theme: { p: { dark: 'b' } } } }, buildTimeConfig: { theme: { dark: false } } }))
vi.mock('#internal/nuxt/host', () => ({ checkAppConfig: vi.fn() }))

describe('dev app config check', () => {
  it('describes the app config schemas and the app config set in `nuxt.config`', () => {
    const nuxt = {
      options: {
        appConfig: { theme: { dark: false }, plain: true },
        _appConfigSchemas: [{ path: ['theme'], node: { p: { dark: 'b' } }, required: false, json: {} }],
      },
    } as unknown as Nuxt
    expect(getAppConfigSchemaModule(nuxt)).toBe([
      'export default {"p":{"theme":{"p":{"dark":"b"}}}}',
      'export const buildTimeConfig = {"theme":{"dark":false},"plain":true}',
    ].join('\n'))
  })

  it('checks the app config of the server against its schemas', async () => {
    const { checkAppConfig } = await import('#internal/nuxt/host')
    const { default: plugin } = await import('../src/runtime/plugins/dev-app-config.ts')
    ;(plugin as unknown as () => void)()
    expect(checkAppConfig).toHaveBeenCalledWith({ theme: { dark: 'yes' } }, { p: { theme: { p: { dark: 'b' } } } }, { theme: { dark: false } })
  })
})
