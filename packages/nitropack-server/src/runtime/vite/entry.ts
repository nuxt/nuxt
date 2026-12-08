import process from 'node:process'
import { performance } from 'node:perf_hooks'
import { viteNodeFetch, viteNodeOptions } from './client.ts'
import type { NuxtSSRContext } from '#app/types'
import runner, { invalidateDepTree, logHmrUpdate } from './runner.ts'

let render: (ssrContext: NuxtSSRContext) => Promise<any>

export default async (ssrContext: NuxtSSRContext): Promise<any> => {
  // Workaround for stub mode
  // https://github.com/nuxt/framework/pull/3983
  // The build still replaces `process.server`, so it has to be assigned here; the flag is not
  // part of Node's `process` type.
  ;(process as unknown as { server: boolean }).server = true
  import.meta.server = true

  // Invalidate cache for files changed since last rendering
  const invalidates = await viteNodeFetch.getInvalidates()
  const updates = invalidateDepTree(invalidates)

  // Execute SSR bundle on demand
  const start = performance.now()
  render = (updates.size || !render) ? (await runner.import(viteNodeOptions.entryPath)).default : render
  if (updates.size) {
    const time = Math.round((performance.now() - start) * 1000) / 1000
    logHmrUpdate(updates.size, time)
  }

  const result = await render(ssrContext)
  return result
}
