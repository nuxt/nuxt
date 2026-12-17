type AsyncLocalStorageLike<T> = {
  getStore(): T | undefined
  run<R>(store: T, callback: () => R): R
}

type AsyncLocalStorageConstructor = new <T>() => AsyncLocalStorageLike<T>

interface RenderContext {
  renderingError: boolean
  urls: readonly string[]
}

const MAX_RENDER_DEPTH = 10

let renderStorage: AsyncLocalStorageLike<RenderContext> | null | undefined

function getRenderStorage (): AsyncLocalStorageLike<RenderContext> | null {
  if (renderStorage !== undefined) {
    return renderStorage
  }
  const ALS = (globalThis as { AsyncLocalStorage?: AsyncLocalStorageConstructor }).AsyncLocalStorage
    ?? (globalThis as { process?: { getBuiltinModule?: (id: string) => { AsyncLocalStorage?: AsyncLocalStorageConstructor } | undefined } }).process?.getBuiltinModule?.('node:async_hooks')?.AsyncLocalStorage
  return (renderStorage = ALS ? new ALS<RenderContext>() : null)
}

export function isRenderingError (): boolean {
  return !!getRenderStorage()?.getStore()?.renderingError
}

export function isRenderLoop (key: string): boolean {
  const urls = getRenderStorage()?.getStore()?.urls
  return !!urls && (urls.includes(key) || urls.length >= MAX_RENDER_DEPTH)
}

export function runInRender<T> (key: string, fn: () => T): T {
  const storage = getRenderStorage()
  if (!storage) {
    return fn()
  }
  const current = storage.getStore()
  return storage.run({
    renderingError: current?.renderingError ?? false,
    urls: current ? [...current.urls, key] : [key],
  }, fn)
}

export function runInErrorRender<T> (fn: () => T): T {
  const storage = getRenderStorage()
  if (!storage) {
    return fn()
  }
  const current = storage.getStore()
  return storage.run({
    renderingError: true,
    urls: current?.urls ?? [],
  }, fn)
}
