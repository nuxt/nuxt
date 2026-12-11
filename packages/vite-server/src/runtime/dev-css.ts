import type { ViteHotContext } from 'vite/types/hot.d.ts'

export const DEV_CLIENT_CSS_EVENT = 'nuxt:vite-server:dev-client-css'
export const DEV_CLIENT_CSS_SEED = 'nuxt:vite-server:dev-client-css:seed'

export type DevClientCssGetter = () => string[] | undefined | Promise<string[] | undefined>

interface DevClientCssStore {
  css?: string[]
  seeded?: Promise<void>
}

const connected = new WeakSet<ViteHotContext>()
const store: DevClientCssStore = {}
let getter: DevClientCssGetter | undefined

/**
 * Subscribe to the CSS pushed over the environment's dev hot channel and request
 * the styles the server module graph has already loaded.
 */
export function connectDevClientCss (): void {
  const hot: ViteHotContext | undefined = import.meta.hot
  if (!hot || connected.has(hot)) {
    return
  }
  connected.add(hot)

  let resolveSeed: (() => void) | undefined
  if (store.css === undefined) {
    store.seeded = new Promise<void>((resolve) => {
      resolveSeed = resolve
    })
  }

  const finishSeed = () => {
    resolveSeed?.()
    resolveSeed = undefined
    store.seeded = undefined
  }

  const onCss = (css: string[]) => {
    store.css = css || []
    finishSeed()
  }

  hot.on(DEV_CLIENT_CSS_EVENT, onCss)
  hot.dispose?.(() => {
    hot.off(DEV_CLIENT_CSS_EVENT, onCss)
    connected.delete(hot)
    store.css = undefined
    finishSeed()
  })
  hot.send(DEV_CLIENT_CSS_SEED)
}

/** Install a direct CSS getter for an in-process dev runner without a hot channel. */
export function setDevClientCss (next: DevClientCssGetter | undefined): void {
  getter = next
}

/** Read the dev CSS from the in-process getter or the latest set pushed over the hot channel. */
export function getDevClientCss (): string[] | undefined | Promise<string[] | undefined> {
  if (getter) {
    return getter()
  }
  if (!store.seeded) {
    return store.css
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    store.seeded,
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        store.seeded = undefined
        resolve()
      }, 1000)
      ;(timer as { unref?: () => void }).unref?.()
    }),
  ]).finally(() => clearTimeout(timer)).then(() => store.css)
}
