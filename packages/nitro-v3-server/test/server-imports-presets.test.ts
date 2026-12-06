import { basename, extname, resolve } from 'pathe'
import { describe, expect, it } from 'vitest'
import type { NuxtConfig } from '@nuxt/schema'

import { getServerImportsPresets } from '../../nitro-compat/src/imports.ts'
import { getH3ImportsPreset, nuxtServerImportsPreset, serverImportsBase, v2ImportsPreset } from '../src/imports.ts'
import { resolveNuxtOptions } from '../../nuxt/src/config/index.ts'

const legacyOptions = (nitroLegacy: NuxtConfig['nitroLegacy']) => resolveNuxtOptions({ nitroLegacy }).nitroLegacy

describe('getServerImportsPresets', () => {
  const flatten = (presets: Array<{ from: string, imports: Array<string | { name: string, as?: string }> }>) =>
    presets.flatMap(preset => preset.imports.map(entry => [typeof entry === 'string' ? entry : entry.as ?? entry.name, preset.from] as const))

  it('is the default preset list with every toggle off', async () => {
    const presets = flatten(await getServerImportsPresets(legacyOptions(false), serverImportsBase))
    const expected = flatten([nuxtServerImportsPreset, ...v2ImportsPreset, await getH3ImportsPreset()])

    expect(presets.sort()).toEqual(expected.sort())
  })

  it('redirects only the portable names the h3 shim provides', async () => {
    const presets = flatten(await getServerImportsPresets(legacyOptions(true), serverImportsBase))
    const source = new Map(presets)

    expect(presets).toHaveLength(source.size)
    // covered by `nuxt/server` alone, so unaffected by the toggles
    expect(source.get('deriveSecret')).toBe('nuxt/server')
    expect(source.get('getRouteRules')).toBe('nuxt/server')
    expect(source.get('defineHandler')).toBe('nuxt/server')
    expect(source.get('defineEventHandler')).toMatch(/runtime[\\/]h3-v1/)
    expect(source.get('getQuery')).toMatch(/runtime[\\/]h3-v1/)
    expect(source.get('useRuntimeConfig')).toMatch(/runtime[\\/]runtime-config/)
  })

  it.each([
    [{ h3: true, config: false }, /runtime[\\/]cache/],
    [{ h3: false, config: true }, /runtime[\\/]cache/],
    [{ h3: false, config: false }, /^nitro\/cache$/],
  ])('resolves the Nitro v2 cached handler and function names with %o', async (toggles, expected) => {
    const source = new Map(flatten(await getServerImportsPresets(legacyOptions(toggles), serverImportsBase)))

    expect(source.get('defineCachedEventHandler')).toMatch(expected)
    expect(source.get('cachedEventHandler')).toMatch(expected)
    expect(source.get('defineCachedFunction')).toMatch(expected)
    expect(source.get('cachedFunction')).toMatch(expected)
    expect(source.get('defineCachedHandler')).toBe('nitro/cache')
  })

  it('builds declarations for every compat file an auto-import is typed from', async () => {
    const { default: configs } = await import('../../nitro-compat/tsdown.config.ts')
    const declared = (configs as Array<{ dts?: unknown, entry?: unknown }>)
      .flatMap(config => config.dts && typeof config.dts === 'object' && 'emitDtsOnly' in config.dts ? config.entry as string[] : [])

    const compatDir = resolve(import.meta.dirname, '../../nitro-compat/src/runtime')
    const sources = new Set((await getServerImportsPresets(legacyOptions(true), serverImportsBase))
      .map(preset => preset.from)
      .filter(from => from.startsWith(compatDir)))

    expect(sources.size).toBeGreaterThan(0)
    for (const from of sources) {
      expect(declared).toContain(`src/runtime/${basename(from, extname(from))}.ts`)
    }
  })
})
