import type { Nuxt, VitePlugin } from '@nuxt/schema'

/**
 * Limit a plugin to the Vite command Nuxt was loaded for. Plugins set up for a server build in
 * the same mode cannot run when a config resolved for a build is reused to start a dev server,
 * as `@nuxt/test-utils` does for Vitest.
 */
export function applyForNuxtCommand<T extends VitePlugin> (nuxt: Nuxt, plugin: T): T {
  const command = nuxt.options.dev ? 'serve' : 'build'
  const apply = plugin.apply
  plugin.apply = (config, env) => env.command === command && (typeof apply === 'function' ? apply(config, env) : !apply || apply === env.command)
  return plugin
}
