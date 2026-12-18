type AsyncLocalStorageLike<T> = {
  getStore(): T | undefined
  run<R>(store: T, callback: () => R): R
}

type AsyncLocalStorageConstructor = new <T>() => AsyncLocalStorageLike<T>

interface Frame {
  active: boolean
  settled?: boolean
  pending?: number
}

interface RenderFrame extends Frame {
  key: string
}

interface RenderContext {
  errorFrames: readonly Frame[]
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

function finishFrame<T> (frame: Frame, run: () => Promise<T>): Promise<T> {
  const settle = () => {
    frame.settled = true
    if (!frame.pending) {
      frame.active = false
    }
  }
  try {
    return run().finally(settle)
  } catch (error) {
    settle()
    throw error
  }
}

export function holdRenderFrameUntil (done: Promise<unknown>): void {
  const frames = getRenderStorage()?.getStore()?.frames
  const current = frames?.[frames.length - 1]
  if (!current || !current.active) {
    return
  }
  current.pending = (current.pending ?? 0) + 1
  done.finally(() => {
    if (--current.pending! === 0 && current.settled) {
      current.active = false
    }
  })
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
  const frame: Frame = { active: true }
  return finishFrame(frame, () => storage.run({
    errorFrames: current ? [...current.errorFrames.filter(f => f.active), frame] : [frame],
    frames: current ? current.frames.filter(f => f.active) : [],
  }, fn))
}
