import { describe, expect, it } from 'vitest'
import type { Nuxt, VitePlugin } from '@nuxt/schema'
import type { ConfigEnv } from 'vite'

import { applyForNuxtCommand } from '../src/internal/vite-plugin.ts'

const env = (command: ConfigEnv['command']) => ({ command, mode: 'test' }) satisfies ConfigEnv
const nuxt = (dev: boolean) => ({ options: { dev } }) as Nuxt

function applies (plugin: VitePlugin, command: ConfigEnv['command']) {
  return (plugin.apply as (config: object, env: ConfigEnv) => boolean)({}, env(command))
}

describe('applyForNuxtCommand', () => {
  it('limits a plugin to the command Nuxt was loaded for', () => {
    expect(applies(applyForNuxtCommand(nuxt(true), { name: 'a' }), 'serve')).toBe(true)
    expect(applies(applyForNuxtCommand(nuxt(true), { name: 'a' }), 'build')).toBe(false)
    expect(applies(applyForNuxtCommand(nuxt(false), { name: 'a' }), 'build')).toBe(true)
    expect(applies(applyForNuxtCommand(nuxt(false), { name: 'a' }), 'serve')).toBe(false)
  })

  it('keeps the condition the plugin already has', () => {
    expect(applies(applyForNuxtCommand(nuxt(false), { name: 'a', apply: 'serve' }), 'build')).toBe(false)
    expect(applies(applyForNuxtCommand(nuxt(false), { name: 'a', apply: 'build' }), 'build')).toBe(true)
    expect(applies(applyForNuxtCommand(nuxt(false), { name: 'a', apply: () => false }), 'build')).toBe(false)
    expect(applies(applyForNuxtCommand(nuxt(false), { name: 'a', apply: () => true }), 'build')).toBe(true)
  })
})
