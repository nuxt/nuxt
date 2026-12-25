import process from 'node:process'
import type { Nuxt } from '@nuxt/schema'
import { useServerBuild } from '@nuxt/kit/internal'

const NODE_RUNNERS = new Set(['node-worker', 'node-process'])

/** Whether the dev server evaluates server code in Node, rather than in another runtime such as `workerd`. */
export function runsServerInNode (nuxt: Nuxt): boolean {
  if (!nuxt.options.dev || useServerBuild(nuxt).buildsSeparately) { return false }
  const nitro = (nuxt as { _nitro?: { options: { devServer?: { runner?: string } } } })._nitro
  if (!nitro) { return false }
  return NODE_RUNNERS.has(nitro.options.devServer?.runner || process.env.NITRO_DEV_RUNNER || 'node-worker')
}
