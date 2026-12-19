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
    ssrFallback: Function as PropType<(release?: boolean) => VNode | undefined>,
    placeholders: Object as PropType<IslandPlaceholderBudgets>,
    namespace: String as PropType<'svg' | 'mathml'>,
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

    // The module a marker loads: its chunk ref and export, and for a remote island the URL it resolves to.
    const importKey = (data: IslandComponentMarker) => {
      const remote = remoteComponentIslands ? props.remote : undefined
      return JSON.stringify([data[1], data[2] ?? 'default', remote?.source, remote?.chunks?.[data[1]]])
    }

    const Loaded = shallowRef<Component>()
    const activeData = shallowRef<IslandComponentMarker>(props.data)
    const preservedFallback = shallowRef<VNode>()
    let loadId = 0
    let requestedKey = importKey(props.data)
    let activeKey: string | undefined
    const load = async (chunk: string, exportName: string) => {
      const id = ++loadId
      const key = requestedKey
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
        props.ssrFallback?.(true)
      }
      activeData.value = props.data
      activeKey = key
      Loaded.value = component
    }
    const loaded = load(props.data[1], props.data[2] ?? 'default')
    watch([() => props.data, () => props.remote], ([next]) => {
      const key = importKey(next)
      if (key !== requestedKey) {
        requestedKey = key
        load(next[1], next[2] ?? 'default')
      } else if (key === activeKey) {
        activeData.value = next
        if (Loaded.value) { props.ssrFallback?.(true) }
      }
    })

    let htmlSlots = new Map<string, VNode[]>()
    watch([() => activeData.value[3], () => props.nonce, () => props.nonces, () => props.remote], () => {
      htmlSlots = new Map()
    })
    const renderHtmlSlot = (html: string): VNode[] => {
      let vnodes = htmlSlots.get(html)
      if (!vnodes) {
        vnodes = htmlToVNodes(html, { nonce: props.nonce, nonces: props.nonces, slots: props.islandSlots, remote: props.remote }, props.placeholders, props.namespace)
        htmlSlots.set(html, vnodes)
      }
      return cloneVNodes(vnodes)
    }
    const fallback = computed(() => props.fallback && cloneVNodes([props.fallback])[0])

    const render = () => {
      if (!Loaded.value) {
        return preservedFallback.value ?? fallback.value
      }
      const data = activeData.value
      const vnode = h(Loaded.value, data[0], Object.fromEntries(
        Object.entries(data[3] ?? {}).map(([name, html]) => [name, () => renderHtmlSlot(html)]),
      )) as VNode & { scopeId?: string | null, slotScopeIds?: string[] | null }
      const loaderVNode = instance?.vnode as (VNode & { slotScopeIds?: string[] | null }) | undefined
      if (data[5]) {
        const ids = data[5].split(' ')
        const slotIds: string[] = []
        for (const id of ids) {
          if (id.endsWith('-s')) { slotIds.push(id) } else if (!vnode.scopeId) { vnode.scopeId = id }
        }
        if (loaderVNode) { loaderVNode.slotScopeIds = slotIds.length ? slotIds : null }
      } else if (loaderVNode) {
        loaderVNode.slotScopeIds = null
      }
      return vnode
    }
    // Replacing the hydrated fallback mounts the component.
    // Otherwise setup suspends and hydrates it.
    return props.fallback ? render : loaded.then(() => render)
  },
})
