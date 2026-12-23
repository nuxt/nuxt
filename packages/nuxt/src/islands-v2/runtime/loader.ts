import { ErrorCodes, computed, createCommentVNode, defineComponent, getCurrentInstance, h, handleError, shallowRef, watch } from 'vue'
import type { Component, FunctionalComponent, PropType, Slots, VNode } from 'vue'
import { importFn as localImportFn } from '#islands-v2-manifest'
import type { IslandComponentMarker } from './utils/markers'
import { slotCallKey } from './utils/slot-call-key'
import { type IslandPlaceholderBudgets, type IslandSlotCalls, type RemoteIsland, cloneVNodes } from './vnode/dom-walker'
import { htmlToVNodes } from './vnode/html-to-vnode'
import { createRemoteImportFn } from './utils/import-fn'
import { renderDiagnostics } from '../../app/diagnostics/render'

import { remoteComponentIslands } from '#build/nuxt.config.mjs'

const LOAD_FAILED: FunctionalComponent = () => null
// Slots of each loaded component already warned about, see `NUXT_E4033`.
const UNSEEN_PROPS_WARNED = new WeakMap<Component, Set<string>>()

export default /* @__PURE__ */ defineComponent({
  name: 'NuxtIslandComponentLoader',
  props: {
    data: {
      type: Array as unknown as PropType<IslandComponentMarker>,
      required: true,
    },
    slotCalls: Object as PropType<IslandSlotCalls>,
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
    const activeSlotCalls = shallowRef(props.slotCalls)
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
      activeSlotCalls.value = props.slotCalls
      activeKey = key
      Loaded.value = component
    }
    let loading = load(props.data[1], props.data[2] ?? 'default')
    // A newer response can request another chunk before the first one has loaded.
    const latestLoad = async (): Promise<void> => {
      const current = loading
      await current
      if (current !== loading) { return latestLoad() }
    }
    watch([() => props.data, () => props.remote], ([next]) => {
      const key = importKey(next)
      if (key !== requestedKey) {
        requestedKey = key
        loading = load(next[1], next[2] ?? 'default')
      } else if (key === activeKey) {
        activeData.value = next
        activeSlotCalls.value = props.slotCalls
        if (Loaded.value) { props.ssrFallback?.(true) }
      } else if (!Loaded.value && preservedFallback.value) {
        // The chunk still failed to load, so the server HTML of the newer response stands in for it.
        preservedFallback.value = props.ssrFallback?.() ?? preservedFallback.value
      }
    })

    let htmlSlots = new Map<string, VNode[]>()
    watch([activeData, activeSlotCalls, () => props.nonce, () => props.nonces, () => props.remote], () => {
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
    const outOfLineCalls = computed(() => new Map(Object.entries(activeData.value[6] ?? {}).map(([name, calls]) => [name, new Map(Object.entries(calls))])))
    // HTML of the call from the DOM, with its comments, else from the marker, else the slot's.
    // Vue renders the slot's fallback when nothing is found.
    const renderSlot = (component: Component, name: string, slotProps: Record<string, unknown> | undefined): VNode[] => {
      const key = slotCallKey(slotProps)
      const call = activeSlotCalls.value?.get(name)?.get(key)
      if (call) { return [createCommentVNode(call.open), ...renderHtmlSlot(call.html), createCommentVNode(call.close)] }
      const outOfLine = outOfLineCalls.value.get(name)?.get(key)
      // The server call had comments too, so each vnode keeps its position in the array.
      if (outOfLine !== undefined) { return [createCommentVNode(), ...renderHtmlSlot(outOfLine), createCommentVNode()] }
      const html = activeData.value[3]
      if (html && Object.hasOwn(html, name)) { return renderHtmlSlot(html[name]!) }
      if (import.meta.dev) { warnUnseenProps(component, name) }
      return []
    }
    const fallback = computed(() => props.fallback && cloneVNodes([props.fallback])[0])

    const render = () => {
      if (!Loaded.value) {
        return preservedFallback.value ?? fallback.value
      }
      const data = activeData.value
      const component = Loaded.value
      // Each slot the server called exists, even when none of its calls left HTML.
      const names = new Set([...Object.keys(data[3] ?? {}), ...activeSlotCalls.value?.keys() ?? [], ...Object.keys(data[6] ?? {})])
      const vnode = h(component, data[0], Object.fromEntries(
        [...names].map(name => [name, (slotProps?: Record<string, unknown>) => renderSlot(component, name, slotProps)]),
      )) as VNode & { scopeId?: string | null, slotScopeIds?: string[] | null }
      const loaderVNode = instance?.vnode as (VNode & { slotScopeIds?: string[] | null }) | undefined
      if (data[5]) {
        const ids = data[5].trim().split(/\s+/)
        const slotIds: string[] = []
        for (const id of ids) {
          if (id.endsWith('-s')) { slotIds.push(id) } else { vnode.scopeId ||= id }
        }
        if (loaderVNode) { loaderVNode.slotScopeIds = slotIds.length ? slotIds : null }
      } else if (loaderVNode) {
        loaderVNode.slotScopeIds = null
      }
      return vnode
    }
    // Replacing the hydrated fallback mounts the component.
    // Otherwise setup suspends and hydrates it.
    return props.fallback ? render : latestLoad().then(() => render)
  },
})

function warnUnseenProps (component: Component, slot: string): void {
  let warned = UNSEEN_PROPS_WARNED.get(component)
  if (warned?.has(slot)) { return }
  if (!warned) { UNSEEN_PROPS_WARNED.set(component, warned = new Set()) }
  warned.add(slot)
  const name = (component as { __name?: string }).__name ?? (component as { name?: string }).name ?? 'anonymous component'
  renderDiagnostics.NUXT_E4033({ slot, name })
}
