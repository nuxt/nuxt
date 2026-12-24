import type { NuxtAppConfig } from '@nuxt/schema'
import { useNuxt } from './context.ts'
import { defu } from 'defu'

export interface SetGlobalHeadOptions {
  /**
   * Where the head is needed.
   *
   * - `all`: rendered on the server and managed by Unhead in the browser.
   * - `server`: rendered into the HTML only. The tags are not added to the client bundle, and
   *   nothing in the browser can change or remove them.
   *
   * @default 'all'
   */
  mode?: 'all' | 'server'
}

export function setGlobalHead (head: Pick<NuxtAppConfig['head'], 'meta' | 'link' | 'style' | 'script' | 'noscript'>, options: SetGlobalHeadOptions & { mode: 'server' }): void
export function setGlobalHead (head: NuxtAppConfig['head'], options?: SetGlobalHeadOptions): void
export function setGlobalHead (head: NuxtAppConfig['head'], options: SetGlobalHeadOptions = {}): void {
  const nuxt = useNuxt()
  // a host without `_serverHead` renders `app.head` only
  if (options.mode === 'server' && nuxt.options._serverHead) {
    const { meta, link, style, script, noscript } = head
    nuxt.options._serverHead = defu({ meta, link, style, script, noscript }, nuxt.options._serverHead)
    return
  }
  nuxt.options.app.head = defu(head, nuxt.options.app.head)
}
