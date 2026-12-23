import { describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import type { AppConfigSchemaEntry } from '@nuxt/schema/internal'
import { z } from 'zod'

import { withDiagnostics } from '../../../test/capture-console.ts'
import { updateAppConfig } from '../src/app-config.ts'
import { runWithNuxtContext } from '../src/context.ts'
import { configDiagnostics } from '../src/diagnostics/config.ts'

describe('updateAppConfig', () => {
  it('merges into the app config deeply and in place, overriding existing values', () => {
    const appConfig = { existing: 'original', keepThis: 'value', nested: { key: 'original' } }
    const nuxt = { options: { appConfig } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ existing: 'updated', newKey: 'newValue', nested: { anotherKey: 'new' } }))

    expect(nuxt.options.appConfig).toBe(appConfig)
    expect(appConfig).toEqual({
      existing: 'updated',
      keepThis: 'value',
      newKey: 'newValue',
      nested: { key: 'original', anotherKey: 'new' },
    })
  })

  it('replaces schemas with their defaults and registers them', () => {
    const appConfig = { icon: { size: '2em' } }
    const entries: AppConfigSchemaEntry[] = []
    const nuxt = { options: { appConfig, _appConfigSchemas: entries } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ icon: z.object({ size: z.string().default('1em'), mode: z.enum(['css', 'svg']).default('css'), color: z.string().nullable().default(null) }) }))

    expect(appConfig).toEqual({ icon: { size: '2em', mode: 'css', color: null } })
    expect(entries).toEqual([{
      path: ['icon'],
      node: { p: { size: 's', mode: { e: ['css', 'svg'] }, color: { o: ['s', 'z'] } } },
      required: false,
      module: true,
      json: expect.objectContaining({ type: 'object', properties: expect.objectContaining({ size: { type: 'string', default: '1em' } }) }),
    }])
  })

  it('keeps a schema declared in `nuxt.config` at the same path', () => {
    const appConfig = { icon: 'from-config' }
    const entry = { path: ['icon'], node: 's', required: false, json: { type: 'string' } } satisfies AppConfigSchemaEntry
    const nuxt = { options: { appConfig, _appConfigSchemas: [entry] } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ icon: z.string().default('from-module') }))

    expect(appConfig).toEqual({ icon: 'from-config' })
    expect(nuxt.options._appConfigSchemas).toEqual([entry])
  })

  it('warns when a module replaces the schema of another module, and checks the existing value against it', () => {
    const warn = vi.spyOn(configDiagnostics, 'NUXT_B5034').mockImplementation(() => undefined as any)
    const invalid = vi.spyOn(configDiagnostics, 'NUXT_B5048').mockImplementation(() => undefined as any)
    const nuxt = { options: { appConfig: {}, _appConfigSchemas: [] } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      updateAppConfig({ icon: z.string().default('a') })
      updateAppConfig({ icon: z.number().default(1) })
    })

    expect(warn).toHaveBeenCalledWith({ path: 'appConfig.icon' })
    expect(invalid).toHaveBeenCalledExactlyOnceWith({ issues: expect.stringMatching(/^`appConfig\.icon`: /) })
    expect(nuxt.options._appConfigSchemas).toEqual([{ path: ['icon'], node: 'n', required: false, module: true, json: { type: 'number', default: 1 }, invalid: { icon: 'a' } }])
    warn.mockRestore()
    invalid.mockRestore()
  })

  it('warns about existing values that do not match a module schema', () => {
    const warn = vi.spyOn(configDiagnostics, 'NUXT_B5048').mockImplementation(() => undefined as any)
    const nuxt = { options: { appConfig: { icon: { size: 123 }, nav: { links: ['a', 1] } }, _appConfigSchemas: [] } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      updateAppConfig({ icon: z.object({ size: z.string().default('1em'), name: z.string() }) })
      updateAppConfig({ theme: z.object({ dark: z.boolean() }) })
      updateAppConfig({ nav: z.object({ links: z.array(z.string()).default([]) }) })
    })

    expect(warn.mock.calls).toEqual([
      [{ issues: expect.stringMatching(/^`appConfig\.icon\.size`: [^\n]+$/) }],
      [{ issues: expect.stringMatching(/^`appConfig\.nav\.links\.1`: [^\n]+$/) }],
    ])
    expect(nuxt.options._appConfigSchemas!.map(entry => entry.invalid)).toEqual([{ 'icon.size': 123 }, undefined, { 'nav.links': ['a', 1] }])
    warn.mockRestore()
  })

  it('does not warn about values within or containing a nested schema from `nuxt.config`', () => {
    const warn = vi.spyOn(configDiagnostics, 'NUXT_B5048').mockImplementation(() => undefined as any)
    const entries: AppConfigSchemaEntry[] = [
      { path: ['theme', 'primary'], node: 's', required: false, json: { type: 'string' } },
      { path: ['theme', 'colors'], node: { p: { accent: 's' } }, required: false, json: { type: 'object' } },
    ]
    const nuxt = { options: { appConfig: { theme: { primary: 'red', colors: { accent: 'red' }, dark: 'bad' } }, _appConfigSchemas: entries } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ theme: z.strictObject({ colors: z.object({ accent: z.number().default(1) }), dark: z.boolean().default(false) }) }))

    expect(warn).toHaveBeenCalledExactlyOnceWith({ issues: expect.stringMatching(/^`appConfig\.theme\.dark`: [^\n]+$/) })
    warn.mockRestore()
  })

  it('keeps existing arrays at schema paths without merging them again', () => {
    const appConfig = { items: ['user'], theme: { colors: ['red'] } }
    const nuxt = { options: { appConfig, _appConfigSchemas: [] } } as unknown as Nuxt

    withDiagnostics(() => runWithNuxtContext(nuxt, () => {
      updateAppConfig({ items: z.array(z.string()).default(['admin']) })
      updateAppConfig({ items: z.array(z.string()).default(['other']), theme: { colors: z.array(z.string()).default(['blue']) } })
    }), 'NUXT_B5034')

    expect(appConfig).toEqual({ items: ['user'], theme: { colors: ['red'] } })
  })

  it('keeps existing arrays and `null` defaults without app config schema support', () => {
    const appConfig = { items: ['user'] }
    const nuxt = { options: { appConfig } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ items: z.array(z.string()).default(['admin']), colour: z.string().nullable().default(null) }))

    expect(appConfig).toEqual({ items: ['user'], colour: null })
  })

  it('replaces schemas with their defaults without app config schema support', () => {
    const appConfig = {}
    const nuxt = { options: { appConfig } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ icon: z.object({ size: z.string().default('1em'), name: z.string() }) }))

    expect(appConfig).toEqual({ icon: { size: '1em' } })
  })

  it('keeps a configured array rather than appending the default of an object schema', () => {
    const appConfig = { theme: { colors: ['blue'] } }
    const nuxt = { options: { appConfig, _appConfigSchemas: [] } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => updateAppConfig({ theme: z.object({ colors: z.array(z.string()).default(['red']) }) }))

    expect(appConfig.theme.colors).toEqual(['blue'])
  })
})
