type AsyncLocalStorageLike<T> = {
  getStore(): T | undefined
  run<R>(store: T, callback: () => R): R
}

type AsyncLocalStorageConstructor = new <T>() => AsyncLocalStorageLike<T>

interface RenderFrame {
  key: string
  active: boolean
}

interface ErrorRenderFrame {
  active: boolean
}

interface RenderContext {
  errorFrames: readonly ErrorRenderFrame[]
  frames: readonly RenderFrame[]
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

function finishFrame<T> (frame: { active: boolean }, run: () => Promise<T>): Promise<T> {
  try {
    return run().finally(() => {
      frame.active = false
    })
  } catch (error) {
    frame.active = false
    throw error
  }
}

export function isRenderingError (): boolean {
  return !!getRenderStorage()?.getStore()?.errorFrames.some(frame => frame.active)
}

export function isRenderLoop (key: string): boolean {
  const frames = getRenderStorage()?.getStore()?.frames
  if (!frames) {
    return false
  }
  let depth = 0
  for (const frame of frames) {
    if (!frame.active) { continue }
    if (frame.key === key) { return true }
    if (++depth >= MAX_RENDER_DEPTH) { return true }
  }
  return false
}

export function runInRender<T> (key: string, fn: () => Promise<T>): Promise<T> {
  const storage = getRenderStorage()
  if (!storage) {
    return fn()
  }
  const current = storage.getStore()
  const frame: RenderFrame = { key, active: true }
  return finishFrame(frame, () => storage.run({
    errorFrames: current ? current.errorFrames.filter(f => f.active) : [],
    frames: current ? [...current.frames.filter(f => f.active), frame] : [frame],
  }, fn))
}

export function runInErrorRender<T> (fn: () => Promise<T>): Promise<T> {
  const storage = getRenderStorage()
  if (!storage) {
    return fn()
  }
  const current = storage.getStore()
  const frame: ErrorRenderFrame = { active: true }
  return finishFrame(frame, () => storage.run({
    errorFrames: current ? [...current.errorFrames.filter(f => f.active), frame] : [frame],
    frames: current ? current.frames.filter(f => f.active) : [],
  }, fn))
}
