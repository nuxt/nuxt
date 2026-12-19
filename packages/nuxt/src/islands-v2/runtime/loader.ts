import { ErrorCodes, computed, defineComponent, getCurrentInstance, h, handleError, shallowRef, watch } from 'vue'
import type { Component, FunctionalComponent, PropType, Slots, VNode } from 'vue'
import { importFn as localImportFn } from '#islands-v2-manifest'
import type { IslandComponentMarker } from './utils/markers'
import { type IslandPlaceholderBudgets, type RemoteIsland, cloneVNodes } from './vnode/dom-walker'
import { htmlToVNodes } from './vnode/html-to-vnode'
import { createRemoteImportFn } from './utils/import-fn'

import { remoteComponentIslands } from '#build/nuxt.config.mjs'

const LOAD_FAILED: FunctionalComponent = () => null

export default /* @__PURE__ */ defineComponent({
  name: 'NuxtIslandComponentLoader',
  props: {
    data: {
      type: Array as unknown as PropType<IslandComponentMarker>,
      required: true,
    },
    nonce: {
      type: String,
      required: true,
    },
    nonces: Array as PropType<readonly string[]>,
    islandSlots: Object as PropType<Slots>,
    remote: Object as PropType<RemoteIsland>,
    fallback: Object as PropType<VNode>,
    ssrFallback: Function as PropType<() => VNode | undefined>,
    placeholders: Object as PropType<IslandPlaceholderBudgets>,
  },
  setup (props) {
    const instance = getCurrentInstance()

    const loadComponent = async (chunk: string, exportName: string) => {
      try {
        // Read per load: a refetched remote island can list different chunk paths.
        const importFn = remoteComponentIslands && props.remote ? createRemoteImportFn(props.remote.source, props.remote.chunks ?? {}) : localImportFn
        return await importFn(chunk, exportName)
      } catch (error) {
        handleError(error, instance, ErrorCodes.ASYNC_COMPONENT_LOADER, false)
        return LOAD_FAILED
      }
    }

    const Loaded = shallowRef<Component>()
    const preservedFallback = shallowRef<VNode>()
    let loadId = 0
    const load = async (chunk: string, exportName: string) => {
      const id = ++loadId
      const component = await loadComponent(chunk, exportName)
      if (id !== loadId) { return }
      if (component === LOAD_FAILED) {
        if (props.fallback && !Loaded.value) { return }
        const ssr = props.ssrFallback?.()
        if (ssr) {
          preservedFallback.value = ssr
          Loaded.value = undefined
          return
        }
      } else {
        preservedFallback.value = undefined
      }
      Loaded.value = component
    }
    const loaded = load(props.data[1], props.data[2] ?? 'default')
    watch([() => props.data[1], () => props.data[2]], ([chunk, exportName]) => load(chunk, exportName ?? 'default'))

    let htmlSlots = new Map<string, VNode[]>()
    watch([() => props.data[3], () => props.nonce, () => props.remote], () => {
      htmlSlots = new Map()
    })
    const renderHtmlSlot = (html: string): VNode[] => {
      let vnodes = htmlSlots.get(html)
      if (!vnodes) {
        vnodes = htmlToVNodes(html, { nonce: props.nonce, nonces: props.nonces, slots: props.islandSlots, remote: props.remote }, props.placeholders)
        htmlSlots.set(html, vnodes)
      }
      return cloneVNodes(vnodes)
    }
    const fallback = computed(() => props.fallback && cloneVNodes([props.fallback])[0])

    const render = () => Loaded.value
      ? h(Loaded.value, props.data[0], Object.fromEntries(
          Object.entries(props.data[3] ?? {}).map(([name, html]) => [name, () => renderHtmlSlot(html)]),
        ))
      : preservedFallback.value ?? fallback.value
    // Replacing the hydrated fallback mounts the component.
    // Otherwise setup suspends and hydrates it.
    return props.fallback ? render : loaded.then(() => render)
  },
})
