import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { resolveAppEntry } from '../src/internal/app-entry.ts'

function createNuxt (options: { dev: boolean, asyncEntry: boolean }) {
  return { options: { appDir: '/nuxt/dist/app/', dev: options.dev, experimental: { asyncEntry: options.asyncEntry } } } as unknown as Nuxt
}

describe('resolveAppEntry', () => {
  it.each([
    { dev: false, asyncEntry: false, entry: '/nuxt/dist/app/entry' },
    { dev: true, asyncEntry: false, entry: '/nuxt/dist/app/entry.async' },
    { dev: false, asyncEntry: true, entry: '/nuxt/dist/app/entry.async' },
    { dev: true, asyncEntry: true, entry: '/nuxt/dist/app/entry.async' },
  ])('resolves $entry with dev: $dev and asyncEntry: $asyncEntry', ({ entry, ...options }) => {
    expect(resolveAppEntry(createNuxt(options))).toBe(entry)
  })
})
