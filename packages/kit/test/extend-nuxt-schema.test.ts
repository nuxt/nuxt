/* eslint-disable @typescript-eslint/no-deprecated -- the deprecated export is what is under test */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { extendNuxtSchema } from '../src/index.ts'
import { runWithNuxtContext } from '../src/context.ts'

type Hook = (name: string, handler: (schemas: unknown[]) => void) => void

const host = (version: string, hook: Hook) => ({ _version: version, hook }) as unknown as Nuxt
const definition = { appConfig: { icon: { size: { $default: '1em' } } } }

function captureWarnings () {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  return () => warn.mock.calls.map(args => args.join(' ')).join('\n')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('extendNuxtSchema', () => {
  it('is exported from the package entry', () => {
    expect(typeof extendNuxtSchema).toBe('function')
  })

  it.each(['3.17.7', '4.7.0'])('pushes the definition onto the `schema:extend` hook of a Nuxt %s host', (version) => {
    const hook = vi.fn<Hook>()
    const schemas: unknown[] = []
    captureWarnings()

    runWithNuxtContext(host(version, hook), () => extendNuxtSchema(definition))

    expect(hook).toHaveBeenCalledWith('schema:extend', expect.any(Function))
    hook.mock.calls[0]![1](schemas)
    expect(schemas).toEqual([definition])
  })

  it('pushes the result of a definition function', () => {
    const hook = vi.fn<Hook>()
    const schemas: unknown[] = []
    captureWarnings()

    runWithNuxtContext(host('4.7.0', hook), () => extendNuxtSchema(() => definition))

    hook.mock.calls[0]![1](schemas)
    expect(schemas).toEqual([definition])
  })

  it('registers the hook when the version of the host cannot be read', () => {
    const hook = vi.fn<Hook>()
    const schemas: unknown[] = []
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    captureWarnings()

    runWithNuxtContext({ hook } as unknown as Nuxt, () => extendNuxtSchema(definition))

    hook.mock.calls[0]![1](schemas)
    expect(schemas).toEqual([definition])
    expect(error).not.toHaveBeenCalled()
  })

  it('registers the hook when the version of the host is not a number', () => {
    const hook = vi.fn<Hook>()
    const schemas: unknown[] = []
    captureWarnings()

    runWithNuxtContext(host('unknown', hook), () => extendNuxtSchema(definition))

    hook.mock.calls[0]![1](schemas)
    expect(schemas).toEqual([definition])
  })

  it.each(['5.0.0', '6.0.0'])('warns and registers nothing on a Nuxt %s host', (version) => {
    const hook = vi.fn<Hook>()
    const warnings = captureWarnings()

    runWithNuxtContext(host(version, hook), () => extendNuxtSchema(definition))

    expect(hook).not.toHaveBeenCalled()
    expect(warnings()).toContain('NUXT_B5049')
    expect(warnings()).toContain('updateAppConfig()')
  })
})
