import type { Nuxt, NuxtAppConfig } from '@nuxt/schema'

import { useNuxt } from '../context.ts'

const SERVER_HEAD_TAGS = ['meta', 'link', 'style', 'script', 'noscript'] as const

/**
 * The head the server renders into every document: `app.head`, followed by the tags that are
 * left out of the client bundle.
 *
 * @internal
 */
export function getServerAppHead (nuxt: Nuxt = useNuxt()): NuxtAppConfig['head'] {
  const head = nuxt.options.app.head
  const serverHead = nuxt.options._serverHead
  if (!serverHead) {
    return head
  }
  const merged: Record<string, unknown> = { ...head }
  for (const tag of SERVER_HEAD_TAGS) {
    if (serverHead[tag]?.length) {
      merged[tag] = [...head[tag] || [], ...serverHead[tag]]
    }
  }
  return merged as NuxtAppConfig['head']
}
