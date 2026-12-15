import type { Nuxt } from '@nuxt/schema'

import { runWithNuxtContext, tryUseNuxt } from '../context.ts'
import { kitDiagnostics } from '../diagnostics/kit-api.ts'

/** Marks a template this function has already wrapped, so that wrapping a copy of the config again is a no-op. */
const wrappedTemplate = Symbol('nuxt.nitro-virtual.wrapped')

/** The shape Nitro accepts for a `nitro.virtual` entry it renders. */
type NitroVirtualTemplate = () => string | Promise<string>

/**
 * A Nuxt instance that reports when a template reads it, then forwards to the real instance.
 * Methods are bound to the real one so that `hook`, `callHook` and friends keep their `this`.
 */
function contextProxy (nuxt: Nuxt, onRead: () => void): Nuxt {
  return new Proxy(nuxt, {
    get (target, property, receiver) {
      onRead()
      const value = Reflect.get(target, property, receiver) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * Nitro renders `virtual` templates during the server bundle, outside the Nuxt context, so a
 * template that calls `useNuxt()` (or a kit helper that does) finds no instance. Each template is
 * rendered with a Nuxt instance in the context that reports the first time it is read, which only
 * happens for a template that reaches for one.
 *
 * `exclude` names the templates Nuxt renders itself. Those already work without a context, and the
 * helpers they reach would resolve differently with one.
 *
 * TODO: remove before Nuxt 5 is released, when modules pass the `nuxt` instance from `setup()`
 * to their templates instead of calling `useNuxt()` from them.
 *
 * @internal
 */
export function wrapNitroVirtualTemplates (nuxt: Nuxt, templates: Record<string, unknown> | undefined, exclude?: Set<string>): void {
  if (!templates) {
    return
  }

  for (const [specifier, entry] of Object.entries(templates)) {
    if (typeof entry !== 'function' || wrappedTemplate in entry || exclude?.has(specifier)) {
      continue
    }

    const template = entry as NitroVirtualTemplate
    let warned = false
    const context = contextProxy(nuxt, () => {
      if (warned) {
        return
      }
      warned = true
      kitDiagnostics.NUXT_B8028({ specifier })
    })

    const wrapped = () => {
      // the template can already be inside a context, either from another wrapper or from the caller
      if (tryUseNuxt()) {
        return template()
      }
      return runWithNuxtContext(context, template)
    }

    Object.defineProperty(wrapped, wrappedTemplate, { value: true })
    templates[specifier] = wrapped
  }
}
