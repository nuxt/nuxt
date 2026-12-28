import { definePlugin } from 'nitro'
import type { NitroApp, NitroAppPlugin } from 'nitro/types'

import { nitroCompatServerDiagnostics } from './diagnostics.ts'
import { getLegacyHookListeners } from './hook-registry.ts'

type Hooks = NonNullable<NitroApp['hooks']>

interface PluginSetup {
  plugin: string
  reported: boolean
}

const legacyApps = new WeakMap<NitroApp, NitroApp>()
const legacyHooks = new WeakMap<Hooks, Hooks>()

let setup: PluginSetup | undefined

function reportClose (name: unknown): void {
  if (name === 'close' && setup && !setup.reported) {
    setup.reported = true
    nitroCompatServerDiagnostics.NUXT_E8017({ plugin: setup.plugin })
  }
}

type Listener = (...args: any[]) => any
type LegacyHookMethod = 'callHookWith' | 'callHookParallel' | 'hookOnce'

function isLegacyHookMethod (key: PropertyKey): key is LegacyHookMethod {
  return key === 'callHookWith' || key === 'callHookParallel' || key === 'hookOnce'
}

/**
 * Whether `value` is the method a full Hookable v6 instance ships under `key`, whose signature
 * differs from v5, rather than one the app or a plugin installed. Hookable binds some of its
 * methods onto the instance, so those are told apart by the name `bind` gives them.
 */
function isNativeHookMethod (hooks: Hooks, key: LegacyHookMethod, value: unknown): boolean {
  const native = Reflect.get(Object.getPrototypeOf(hooks) ?? {}, key)
  return typeof native === 'function' && (value === native || (value as Listener).name === `bound ${native.name}`)
}

/**
 * The Hookable v5 methods Nitro v2 hooks had and Nitro v3's `HookableCore` lacks, with their
 * v5 behaviour: `callHookWith` hands a copy of the listeners to the caller and returns what it
 * returns, `callHookParallel` starts every listener at once and returns a promise, and `hookOnce`
 * registers through the legacy `hook`. `beforeEach` and `afterEach` are left out, as they would
 * not run on calls Nitro makes directly.
 */
function createLegacyHookMethods (hooks: Hooks, legacy: Hooks) {
  const listeners = (name: string): Listener[] => {
    const map = (hooks as { _hooks?: Record<string, Listener[] | undefined> })._hooks
    if (map && typeof map === 'object') {
      const registered = Object.hasOwn(map, name) ? map[name] : undefined
      return Array.isArray(registered) ? [...registered] : []
    }
    return getLegacyHookListeners(hooks, name)
  }
  const callHookWith = (caller: (listeners: Listener[], args: any[]) => any, name: string, ...args: any[]) => caller(listeners(name), args)
  return {
    callHookWith,
    callHookParallel: (name: string, ...args: any[]) => callHookWith(
      (fns, args) => Promise.all(fns.map(fn => new Promise(resolve => resolve(fn(...args))))),
      name,
      ...args,
    ),
    hookOnce: (name: string, fn: Listener) => {
      if (!name || typeof fn !== 'function') {
        return () => {}
      }
      let unregister: (() => void) | undefined
      let target: Listener | undefined = fn
      const off = () => {
        target = undefined
        unregister?.()
        unregister = undefined
      }
      const once: Listener = (...args) => {
        const current = target
        if (!current) {
          return
        }
        off()
        return current(...args)
      }
      unregister = Reflect.apply(legacy.hook, legacy, [name, once])
      return off
    },
  }
}

/**
 * The hooks as Nitro v2 exposed them, with a `callHook` that always returns a promise.
 * Registration and removal go to the hooks Nitro runs. Each `callHook` and `hook` handed
 * out keeps the method it was created for, so a plugin that replaces either with one
 * calling the previous method reaches the listeners. While prerendering, `hook` reports
 * the first `close` listener each named plugin registers during its setup.
 */
function toLegacyHooks (hooks: Hooks): Hooks {
  let legacy = legacyHooks.get(hooks)
  if (!legacy) {
    let callDelegate: Hooks['callHook'] | undefined
    let callHook: Hooks['callHook'] | undefined
    let hookDelegate: Hooks['hook'] | undefined
    let hook: Hooks['hook'] | undefined
    let methods: ReturnType<typeof createLegacyHookMethods> | undefined
    const replaced: Partial<Record<LegacyHookMethod, unknown>> = {}
    legacy = new Proxy(hooks, {
      has: (target, key) => isLegacyHookMethod(key) || Reflect.has(target, key),
      get: (target, key) => {
        if (key === 'callHook') {
          const current = target.callHook
          if (current !== callDelegate || !callHook) {
            callDelegate = current
            callHook = (...args) => new Promise(resolve => resolve(Reflect.apply(current, target, args)))
          }
          return callHook
        }
        if (key === 'hook' && import.meta.prerender) {
          const current = target.hook
          if (current !== hookDelegate || !hook) {
            hookDelegate = current
            hook = (name, ...args) => {
              reportClose(name)
              return Reflect.apply(current, target, [name, ...args])
            }
          }
          return hook
        }
        const value = Reflect.get(target, key)
        if (isLegacyHookMethod(key) && (value === undefined || isNativeHookMethod(target, key, value))) {
          methods ||= createLegacyHookMethods(target, legacy!)
          return replaced[key] ?? methods[key]
        }
        return value
      },
      set: (target, key, value) => {
        // a replacement follows the v5 signature, and Hookable v6 calls its own method with another
        if (isLegacyHookMethod(key) && isNativeHookMethod(target, key, Reflect.get(target, key))) {
          replaced[key] = value
          return true
        }
        return Reflect.set(target, key, value)
      },
    })
    legacyHooks.set(hooks, legacy)
  }
  return legacy
}

/** The `nitroApp` as Nitro v2 code sees it, the same object for every caller. */
export function toLegacyApp (nitroApp: NitroApp): NitroApp {
  let legacy = legacyApps.get(nitroApp)
  if (!legacy) {
    legacy = new Proxy(nitroApp, {
      get: (target, key) => {
        const value = Reflect.get(target, key)
        return key === 'hooks' && value ? toLegacyHooks(value) : value
      },
    })
    legacyApps.set(nitroApp, legacy)
  }
  return legacy
}

/**
 * Hand a plugin written for Nitro v2 the `nitroApp` it expects. `name` identifies the plugin
 * in diagnostics, which cover what it does until it returns or the promise it returns settles.
 */
export function wrapLegacyPlugin (plugin: NitroAppPlugin, name?: string): NitroAppPlugin {
  return definePlugin((nitroApp) => {
    const legacyApp = toLegacyApp(nitroApp) as typeof nitroApp
    if (!import.meta.prerender || !name) {
      return plugin(legacyApp)
    }
    const previous = setup
    const current: PluginSetup = { plugin: name, reported: false }
    setup = current
    const done = () => {
      if (setup === current) {
        setup = previous
      }
    }
    let result: ReturnType<NitroAppPlugin>
    try {
      result = plugin(legacyApp)
    } catch (error) {
      done()
      throw error
    }
    if (typeof result?.then === 'function') {
      result.then(done, done)
    } else {
      done()
    }
    return result
  })
}
