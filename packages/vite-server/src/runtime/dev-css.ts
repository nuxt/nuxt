import type { ViteHotContext } from 'vite/types/hot.d.ts'

export const DEV_CLIENT_CSS_EVENT = 'nuxt:vite-server:dev-client-css'
export const DEV_CLIENT_CSS_SEED = 'nuxt:vite-server:dev-client-css:seed'
export const DEV_CLIENT_CSS_SEEDED = 'nuxt:vite-server:dev-client-css:seeded'

export type DevClientCssGetter = () => string[] | undefined | Promise<string[] | undefined>

interface DevClientCssStore {
  css?: string[]
  /** Set while the dev server responds to seed requests. */
  hot?: ViteHotContext
}

const SEED_TIMEOUT = 1000

const connected = new WeakSet<ViteHotContext>()
const store: DevClientCssStore = {}
const pendingSeeds = new Map<number, () => void>()
let lastSeed = 0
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
  store.hot = hot

  const onCss = (css: string[]) => {
    store.css = css || []
  }
  const onSeeded = (seed: number) => {
    store.hot = hot
    pendingSeeds.get(seed)?.()
  }

  hot.on(DEV_CLIENT_CSS_EVENT, onCss)
  hot.on(DEV_CLIENT_CSS_SEEDED, onSeeded)
  hot.dispose?.(() => {
    hot.off(DEV_CLIENT_CSS_EVENT, onCss)
    hot.off(DEV_CLIENT_CSS_SEEDED, onSeeded)
    connected.delete(hot)
    store.css = undefined
    store.hot = undefined
    for (const resolve of pendingSeeds.values()) { resolve() }
  })
  hot.send(DEV_CLIENT_CSS_SEED, ++lastSeed)
}

/** Install a direct CSS getter for an in-process dev runner without a hot channel. */
export function setDevClientCss (next: DevClientCssGetter | undefined): void {
  getter = next
}

/**
 * Read the dev CSS from the in-process getter, or request the current set over the hot channel.
 *
 * Some runtimes fetch modules over another channel than the pushed CSS (workerd with the
 * Cloudflare plugin), so a module can be evaluated before the push that lists its styles arrives.
 */
export function getDevClientCss (): string[] | undefined | Promise<string[] | undefined> {
  if (getter) {
    return getter()
  }
  const { hot } = store
  if (!hot) {
    return store.css
  }
  const seed = ++lastSeed
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      store.hot = undefined
      resolve()
    }, SEED_TIMEOUT)
    ;(timer as { unref?: () => void }).unref?.()
    pendingSeeds.set(seed, () => {
      clearTimeout(timer)
      resolve()
    })
    hot.send(DEV_CLIENT_CSS_SEED, seed)
  }).finally(() => pendingSeeds.delete(seed)).then(() => store.css)
}
