import { cloneVNode, createCommentVNode, createElementBlock, defineComponent, getCurrentInstance, h, onMounted, provide, shallowRef } from 'vue'
import type { Component, ComponentInternalInstance, ComponentOptions, DefineSetupFnComponent, FunctionalComponent, InjectionKey, RendererNode, Slot, SlotsType, VNode } from 'vue'
import { isPromise } from '@vue/shared'
import { useNuxtApp } from '../nuxt'
import { renderDiagnostics } from '../diagnostics/render'
import ServerPlaceholder from './server-placeholder'
import { elToStaticVNode, isVaporSlot, sanitizeTag } from './utils'

import { clientNodePlaceholder, vapor } from '#build/nuxt.config.mjs'

export const clientOnlySymbol: InjectionKey<boolean> = Symbol.for('nuxt:client-only')

const STATIC_DIV = '<div></div>'

function isPlaceholderComment (el: RendererNode) {
  return el.nodeName === '#comment' && el.nodeValue === 'placeholder'
}

function createPlaceholder (el?: RendererNode | null) {
  if (el && !isPlaceholderComment(el)) {
    return elToStaticVNode(el, STATIC_DIV)
  }
  return clientNodePlaceholder ? createCommentVNode('placeholder') : h('div')
}

// Reuse the placeholder already rendered: a new static vnode would not carry the element in production.
function renderPlaceholder (instance: ComponentInternalInstance) {
  return instance.isMounted ? instance.subTree : createPlaceholder(instance.vnode.el)
}

const SlotRenderer: FunctionalComponent<{ slot: Slot }> = props => props.slot({})
SlotRenderer.props = ['slot']

interface ClientOnlyProps {
  fallback?: string
  placeholder?: string
  placeholderTag?: string
  fallbackTag?: string
}

type ClientOnlySlots = SlotsType<{
  default?: () => VNode[]
  /**
   * Specify a content to be rendered on the server and displayed until `<ClientOnly>` is mounted in the browser.
   */
  fallback?: () => VNode[]
  placeholder?: () => VNode[]
}>

const ClientOnly = defineComponent({
  name: 'ClientOnly',
  inheritAttrs: false,
  props: ['fallback', 'placeholder', 'placeholderTag', 'fallbackTag'],
  ...(import.meta.dev && {
    slots: Object as ClientOnlySlots,
  }),
  setup (props, { slots, attrs }) {
    const mounted = shallowRef(false)
    onMounted(() => { mounted.value = true })
    // Bail out of checking for pages/layouts as they might be included under `<ClientOnly>` 🤷‍♂️
    if (import.meta.dev) {
      const nuxtApp = useNuxtApp()
      nuxtApp._isNuxtPageUsed = true
      nuxtApp._isNuxtLayoutUsed = true
    }
    const vm = getCurrentInstance()
    if (vm) {
      vm._nuxtClientOnly = true
    }
    provide(clientOnlySymbol, true)
    return () => {
      if (mounted.value) {
        const vnodes = slots.default?.()
        if (vnodes && vnodes.length === 1 && !(vapor && isVaporSlot(slots.default))) {
          return [cloneVNode(vnodes[0]!, attrs)]
        }
        if (import.meta.dev && vapor && isVaporSlot(slots.default) && attrs && Object.keys(attrs).length > 0) {
          renderDiagnostics.NUXT_E4021()
        }
        return vnodes
      }
      const slot = slots.fallback || slots.placeholder
      if (slot) { return h(SlotRenderer, { slot }) }
      const fallbackStr = props.fallback || props.placeholder || ''
      const fallbackTag = sanitizeTag(props.fallbackTag || props.placeholderTag, 'span')
      return createElementBlock(fallbackTag, attrs, fallbackStr)
    }
  },
}) as unknown as DefineSetupFnComponent<ClientOnlyProps, {}, ClientOnlySlots>

export default ClientOnly

const cache = new WeakMap()

/* @__NO_SIDE_EFFECTS__ */
export function createClientOnly<T extends ComponentOptions> (component: T): Component {
  if (import.meta.server) {
    return ServerPlaceholder
  }
  if (cache.has(component)) {
    return cache.get(component)
  }

  const clone = { ...component }

  if (clone.render) {
    // override the component render (non script setup component) or dev mode
    clone.render = (ctx: any, cache: any, $props: any, $setup: any, $data: any, $options: any) => {
      if ($setup.mounted$ ?? ctx.mounted$) {
        const res = component.render?.bind(ctx)(ctx, cache, $props, $setup, $data, $options)
        return (res.children === null || typeof res.children === 'string')
          ? cloneVNode(res)
          : h(res)
      }
      return renderPlaceholder(ctx._)
    }
  } else {
    // handle runtime-compiler template
    const placeholderTemplate = clientNodePlaceholder ? '<!--placeholder-->' : '<div></div>'
    clone.template &&= `
      <template v-if="mounted$">${component.template}</template>
      <template v-else>${placeholderTemplate}</template>
    `
  }

  clone.setup = (props, ctx) => {
    const nuxtApp = useNuxtApp()
    const mounted$ = shallowRef(nuxtApp.isHydrating === false)
    // A Vapor component has no virtual-DOM instance, so
    // getCurrentInstance() can return null here (as in <ClientOnly>).
    const instance = getCurrentInstance()
    if (instance) {
      instance._nuxtClientOnly = true
    }
    provide(clientOnlySymbol, true)

    if (nuxtApp.isHydrating && instance) {
      const attrs = { ...instance.attrs }
      // remove existing directives during hydration
      const directives = extractDirectives(instance)
      // prevent attrs inheritance since a staticVNode is rendered before hydration
      for (const key in attrs) {
        delete instance.attrs[key]
      }

      onMounted(() => {
        Object.assign(instance.attrs, attrs)
        instance.vnode.dirs = directives
      })
    }

    onMounted(() => {
      mounted$.value = true
    })
    const setupState = component.setup?.(props, ctx) || {}

    if (isPromise(setupState)) {
      return Promise.resolve(setupState).then((setupState) => {
        if (typeof setupState !== 'function') {
          setupState ||= {}
          setupState.mounted$ = mounted$
          return setupState
        }
        return (...args: any[]) => {
          if (mounted$.value || !nuxtApp.isHydrating) {
            const res = setupState(...args)
            return (res.children === null || typeof res.children === 'string')
              ? cloneVNode(res)
              : h(res)
          }
          return renderPlaceholder(instance)
        }
      })
    } else {
      if (typeof setupState === 'function') {
        return (...args: any[]) => {
          if (mounted$.value) {
            const res = setupState(...args)
            const attrs = clone.inheritAttrs !== false ? ctx.attrs : undefined

            return (res.children === null || typeof res.children === 'string')
              ? cloneVNode(res, attrs)
              : h(res, attrs)
          }
          return renderPlaceholder(instance)
        }
      }
      return Object.assign(setupState, { mounted$ })
    }
  }

  cache.set(component, clone)

  return clone
}

function extractDirectives (instance: ComponentInternalInstance | null) {
  if (!instance || !instance.vnode.dirs) { return null }
  const directives = instance.vnode.dirs
  instance.vnode.dirs = null
  return directives
}
