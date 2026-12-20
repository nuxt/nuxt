import { nitroCompatServerDiagnostics } from './diagnostics.ts'

export interface HookLifecycleContext {
  name: string
  args: any[]
  context: Record<string, any>
}

interface Hooks {
  hook: (name: any, fn: any) => () => void
  removeHook?: (name: any, fn: any) => void
  clearHook?: (name: any) => void
  removeAllHooks?: () => void
}

/** The Nitro v2 hook names the bridge emits from the v3 `response` hook. */
export const LEGACY_RESPONSE_HOOKS = ['beforeResponse', 'afterResponse'] as const

/** Hooks that can pass a per-listener runner on one of their arguments, mapped to its argument index. */
const RUNNER_ARG_INDEX: Record<string, number> = {
  'beforeResponse': 1,
  'afterResponse': 1,
  'render:response': 0,
}

// keyed on the hooks object rather than in module state: the renderer is bundled
// separately from the plugins, so only the shared object can carry the answer across
const kListening = Symbol.for('nuxt.compat.hook-listeners')
const kBridged = Symbol.for('nuxt.compat.hook-bridge')
const kRunLegacyListener = Symbol.for('nuxt.compat.run-legacy-listener')
const kRunLegacyLifecycle = Symbol.for('nuxt.compat.run-legacy-lifecycle')

export interface LegacyHookRunner {
  [kRunLegacyListener]: (listener: (...args: any[]) => unknown) => unknown
  [kRunLegacyLifecycle]?: (callback: (ctx: HookLifecycleContext) => void, ctx: HookLifecycleContext) => void
}

export function attachLegacyHookRunner<T extends object> (
  target: T,
  run: (listener: (...args: any[]) => unknown) => unknown,
  runLifecycle?: (callback: (ctx: HookLifecycleContext) => void, ctx: HookLifecycleContext) => void,
): T & LegacyHookRunner {
  Object.defineProperty(target, kRunLegacyListener, { value: run, configurable: true })
  if (runLifecycle) {
    Object.defineProperty(target, kRunLegacyLifecycle, { value: runLifecycle, configurable: true })
  }
  return target as T & LegacyHookRunner
}

interface ObservedListener {
  fn: unknown
  registered: unknown
}

type ObservedHooks = Hooks & { [kListening]?: Map<string, ObservedListener[]>, [kBridged]?: boolean }

function wrapLegacyListener (name: string, fn: (...args: any[]) => any): (...args: any[]) => any {
  const runnerIndex = RUNNER_ARG_INDEX[name]
  if (runnerIndex === undefined) {
    return fn
  }
  return (...args: any[]) => {
    const runner = args[runnerIndex] as Partial<LegacyHookRunner> | undefined
    if (runner && typeof runner[kRunLegacyListener] === 'function') {
      return runner[kRunLegacyListener](fn)
    }
    return fn(...args)
  }
}

/** Record that the v2 response hooks will be emitted, so a listener is not warned about. */
export function markLegacyHookBridge (hooks: Hooks | undefined): void {
  if (hooks) {
    Object.defineProperty(hooks, kBridged, { value: true, configurable: true })
  }
}

/**
 * Record which hook names have a listener, by observing registrations and removals through
 * the public `hook` and `removeHook` methods (`hookOnce`, `addHooks` and the returned
 * unregister functions go through them too), since Hookable has no public way to ask. The
 * v2 hooks the compat layer emits cost a body read and a header snapshot, which an app with
 * no v2 hook should not pay.
 */
export function observeLegacyHooks (hooks: Hooks | undefined): void {
  if (!hooks || (hooks as ObservedHooks)[kListening]) {
    return
  }
  const listeners = new Map<string, ObservedListener[]>()
  Object.defineProperty(hooks, kListening, { value: listeners, configurable: true })

  // adopt listeners already registered before observation began; lifecycle callbacks are
  // isolated at invocation time in `callHookWith` so their unregister identities stay intact
  const internalHooks = hooks as unknown as {
    _hooks?: Record<string, unknown[] | undefined>
    _before?: Array<(ctx: HookLifecycleContext) => void>
    _after?: Array<(ctx: HookLifecycleContext) => void>
    callHookWith?: (caller: (...args: any[]) => any, name: string, args: any[]) => any
  }
  if (internalHooks._hooks && typeof internalHooks._hooks === 'object') {
    for (const [name, fns] of Object.entries(internalHooks._hooks)) {
      if (!Array.isArray(fns) || fns.length === 0) {
        continue
      }
      const tracked: ObservedListener[] = []
      for (let i = 0; i < fns.length; i++) {
        const fn = fns[i]
        if (typeof fn === 'function') {
          const registered = wrapLegacyListener(name, fn as (...args: any[]) => any)
          fns[i] = registered
          tracked.push({ fn, registered })
        }
      }
      if (tracked.length > 0) {
        listeners.set(name, tracked)
      }
    }
  }

  const callHookWith = internalHooks.callHookWith?.bind(hooks)
  if (callHookWith) {
    internalHooks.callHookWith = (caller, name, args) => {
      const runnerIndex = RUNNER_ARG_INDEX[name]
      const runner = runnerIndex !== undefined ? args[runnerIndex] as Partial<LegacyHookRunner> | undefined : undefined
      const runLifecycle = runner && typeof runner[kRunLegacyLifecycle] === 'function'
        ? runner[kRunLegacyLifecycle]
        : undefined
      if (!runLifecycle || !internalHooks._hooks || (!internalHooks._before && !internalHooks._after)) {
        return callHookWith(caller, name, args)
      }
      const ctx: HookLifecycleContext = { name, args, context: {} }
      const runList = (callbacks: Array<(ctx: HookLifecycleContext) => void> | undefined) => {
        if (!callbacks) {
          return
        }
        for (const callback of [...callbacks]) {
          if (typeof callback === 'function') {
            runLifecycle(callback, ctx)
          }
        }
      }
      runList(internalHooks._before)
      const fns = internalHooks._hooks[name]
      const result = caller(Array.isArray(fns) ? [...fns] : [], args, name)
      if (result && typeof result.then === 'function') {
        return Promise.resolve(result).finally(() => runList(internalHooks._after))
      }
      runList(internalHooks._after)
      return result
    }
  }

  const register = hooks.hook.bind(hooks)
  const reported = new Set<string>()
  hooks.hook = (name: string, fn: (...args: any[]) => any) => {
    const isLegacyResponseHook = (LEGACY_RESPONSE_HOOKS as readonly string[]).includes(name)
    let registered: (...args: any[]) => any = fn
    if (typeof fn === 'function') {
      registered = wrapLegacyListener(name, fn)
      listeners.set(name, [...listeners.get(name) ?? [], { fn, registered }])
    }
    if (isLegacyResponseHook && !(hooks as ObservedHooks)[kBridged] && !reported.has(name)) {
      reported.add(name)
      nitroCompatServerDiagnostics.NUXT_E8010({ hook: name })
    }
    return register(name, registered)
  }
  const unregister = hooks.removeHook?.bind(hooks)
  if (unregister) {
    hooks.removeHook = (name: string, fn: unknown) => {
      const fns = listeners.get(name)
      const index = fns?.findIndex(entry => entry.fn === fn || entry.registered === fn) ?? -1
      let target = fn
      if (index !== -1) {
        const [removed] = fns!.splice(index, 1)
        target = removed!.registered
      }
      unregister(name, target)
    }
  }
  const clear = hooks.clearHook?.bind(hooks)
  if (clear) {
    hooks.clearHook = (name: string) => {
      listeners.delete(name)
      clear(name)
    }
  }
  const clearAll = hooks.removeAllHooks?.bind(hooks)
  if (clearAll) {
    hooks.removeAllHooks = () => {
      listeners.clear()
      clearAll()
    }
  }
}

export function hasLegacyHookListener (hooks: Hooks | undefined, name: string): boolean {
  return !!(hooks as ObservedHooks | undefined)?.[kListening]?.get(name)?.length
}
