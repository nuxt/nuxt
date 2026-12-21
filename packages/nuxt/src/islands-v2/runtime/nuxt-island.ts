import type { DefineSetupFnComponent, PropType, SlotsType, VNode } from 'vue'
import { createStaticVNode, defineComponent, getCurrentInstance, onMounted, shallowRef, toRaw, useId, watch } from 'vue'
import type { MarkerSet, NuxtAppLiterals, NuxtIslandResponse } from '#app/types'
import { type NuxtApp, useNuxtApp } from '#app/nuxt'
import { createError, isNuxtError } from '#app/composables/error'
import { useIslandFetch } from '#app/components/island-fetch'
import { stripIslandScopeId, withIslandScopeId } from '#app/components/utils'
import { renderDiagnostics } from '#app/diagnostics/render'
import type { RemoteIsland } from './vnode/dom-walker'
import { staticIslandOf } from './vnode/static-island'
import { type MarkerNonces, createMarkerNonce, createMarkerSet, readMarkerNonces } from './utils/marker-nonces'
import { rebindMarkers } from './utils/marker-rebind'
import { readChunkPaths, readRemoteResponse } from './utils/remote'
import { renderIslandSlots } from '#build/island-slots'

import { remoteComponentIslands } from '#build/nuxt.config.mjs'

interface NuxtIslandProps {
  name: NuxtAppLiterals['islandName']
  lazy?: boolean
  props?: Record<string, any>
  context?: Record<string, any>
  scopeId?: string | undefined | null
  source?: string
  dangerouslyLoadClientComponents?: boolean
}

type NuxtIslandEmits = {
  error: (error: unknown) => void
}

type NuxtIslandSlots = SlotsType<{
  fallback?: (props: { error: unknown }) => VNode[]
  [name: string]: ((props: any) => VNode[]) | undefined
}>

const ERROR_PAYLOAD_PREFIX = 'nuxt-island-error:'
// Fresh nonce for each response nonce, per Nuxt app and island key. See `rebindMarkerNonces`.
// Keying by island stops a response copying another island's public nonce from getting its fresh one.
let REBOUND_NONCES: WeakMap<NuxtApp, Map<string, Map<string, string>>> | undefined
let MISSING_NONCES_WARNED: Set<string> | undefined
const MAX_CHECKED_NONCES = 2

const NuxtIsland = defineComponent({
  name: 'NuxtIsland',
  inheritAttrs: false,
  props: {
    name: {
      type: String,
      required: true,
    },
    lazy: Boolean,
    props: Object,
    context: {
      type: Object,
      default: () => ({}),
    },
    scopeId: String as PropType<string | undefined | null>,
    source: String,
    dangerouslyLoadClientComponents: Boolean,
  },
  emits: ['error'],
  async setup (props, { expose, emit, slots }) {
    const nuxtApp = useNuxtApp()
    const instance = getCurrentInstance()!
    const serverIsland = import.meta.server ? shallowRef<{ html: string, markers: MarkerSet } | undefined>() : undefined
    const tree = !import.meta.server ? shallowRef<VNode | undefined>() : undefined
    const id = useId()
    const errorKey = `${ERROR_PAYLOAD_PREFIX}${id}`

    const { error, islandKey, fetchComponent, load } = useIslandFetch({
      props,
      uid: id,
      emit,
      // Separate renders would each get their own nonces, but the payload keeps one set.
      shareServerFetch: true,
      // The build constant keeps the guard out of builds without remote islands.
      readRemoteResponse: remoteComponentIslands ? readRemoteResponse : undefined,
      toPayload: ({ html, chunks, nonce, nonces, ...rest }) => {
        const data: Partial<NuxtIslandResponse> = remoteComponentIslands && chunks && remoteOf(props, { chunks })?.chunks ? { ...rest, chunks } : rest
        const revive: Partial<NuxtIslandResponse> = {}
        if (data.head) { revive.head = data.head }
        if (data.chunks) { revive.chunks = data.chunks }
        return { revive, data: import.meta.server ? data : { ...data, html, nonce, nonces } }
      },
      apply: async (res) => {
        if (typeof res.html !== 'string') {
          throw createError({ status: 500, statusText: `Island ${props.name} response has no HTML` })
        }
        const remote = remoteComponentIslands ? remoteOf(props, res) : undefined
        const markerNonces = readMarkerNonces(res, !!remote)
        if (!markerNonces) {
          throw createError({ status: 500, statusText: `Island ${props.name} response has no valid marker nonce` })
        }
        const html = withIslandScopeId(res.html, props.scopeId)
        if (import.meta.server) {
          const hasMarkers = holdsNonces(html, markerNonces)
          let boundHtml = html
          let bound: MarkerNonces = markerNonces
          if (hasMarkers) {
            const rebound = rebindMarkers(html, markerNonces, reboundNoncesOf(nuxtApp, islandKey.value))
            boundHtml = rebound.html
            bound = { nonce: rebound.nonce, nonces: rebound.nonces }
          }
          const islands = nuxtApp.ssrContext?.islands
          if (islands && !remote && hasMarkers && islands.markers.nonce !== markerNonces.nonce) {
            for (const nonce of [bound.nonce, ...bound.nonces ?? []]) { islands.nested.add(nonce) }
            Object.assign(islands.chunks, res.chunks)
          }
          serverIsland!.value = { html: boundHtml, markers: createMarkerSet(bound.nonce) }
          // The only nonces the client hydrates this HTML with. See `islandNonces`.
          nuxtApp.payload.islandNonces ||= {}
          nuxtApp.payload.islandNonces[islandKey.value] = hasMarkers ? bound : 0
          if (hasMarkers && nuxtApp.ssrContext) {
            nuxtApp.ssrContext['~islandClientRuntime'] = true
          }
        } else {
          const applied = ++appliedResponses
          const key = islandKey.value
          if (!holdsNonces(html, markerNonces)) {
            tree!.value = createStaticVNode(html, 1)
          } else {
            const { htmlToVNode } = await import('./vnode/client')
            // A response applied meanwhile is newer, and one for props the island no longer has is stale.
            if (applied !== appliedResponses || islandKey.value !== key) { return }
            tree!.value = htmlToVNode(html, { ...markerNonces, previous: tree!.value, slots, remote })
          }
          inert = false
        }
      },
    })

    // Set while the tree is the server HTML hydrated inert, which is fetched again once mounted.
    // That HTML is still a whole render of the island, so it stays on screen if the fetch fails,
    // but only for as long as the island has the props it was rendered with.
    let inert = false
    let appliedResponses = 0
    // A response applied during hydration, shown once mounted unless a later one or other props replace it.
    let deferred: { tree: VNode | undefined, applied: number, key: string } | undefined
    if (import.meta.client) {
      watch(islandKey, () => { inert = false })
      watch(error, (value) => { if (value && !inert) { tree!.value = undefined } })
      onMounted(() => {
        if (deferred) {
          if (deferred.applied === appliedResponses && deferred.key === islandKey.value) { tree!.value = deferred.tree }
          deferred = undefined
        } else if (inert) {
          fetchComponent(true)
        }
      })
    }

    expose({
      refresh: () => fetchComponent(true),
    })

    await load(!import.meta.server
      ? async () => {
        const serverError = toRaw(nuxtApp.payload.data[errorKey])
        if (serverError) {
          error.value = serverError
          return
        }
        // Only the inline payload always comes from the render of this HTML.
        const stored = toRaw(nuxtApp.payload.islandNonces)?.[islandKey.value]
        // HTML without markers hydrates with a nonce no comment carries.
        const markerNonces = stored === 0 ? { nonce: createMarkerNonce() } : readMarkerNonces(stored, false)
        let entry = toRaw(nuxtApp.payload.data[islandKey.value])
        if (import.meta.dev && !markerNonces) { warnMissingNonces(props.name, islandKey.value) }
        const el = instance.vnode.el as Node
        // A response applied while the client runtime loads is newer than the server HTML.
        // The server HTML still hydrates, inert, and the newer tree replaces it once mounted.
        const applied = appliedResponses
        const deferNewer = (domToVNode: typeof import('./vnode/client')['domToVNode']) => {
          if (applied === appliedResponses) { return false }
          deferred = { tree: tree!.value, applied: appliedResponses, key: islandKey.value }
          tree!.value = domToVNode(el, { nonce: createMarkerNonce() })
          return true
        }
        if (stored === 0) {
          const staticIsland = staticIslandOf(el)
          if (staticIsland) {
            entry ||= nuxtApp.payload.data[islandKey.value] = {}
            entry.nonce = markerNonces!.nonce
            entry.nonces = undefined
            entry.html = stripIslandScopeId(staticIsland.html, props.scopeId)
            tree!.value = staticIsland.vnode
            return
          }
          const { domToVNode, outerHTMLOf } = await import('./vnode/client')
          if (deferNewer(domToVNode)) { return }
          entry ||= nuxtApp.payload.data[islandKey.value] = {}
          entry.nonce = markerNonces!.nonce
          entry.nonces = undefined
          entry.html = stripIslandScopeId(outerHTMLOf(el, markerNonces!.nonce), props.scopeId)
          tree!.value = domToVNode(el, { nonce: markerNonces!.nonce })
          return
        }
        if (!markerNonces || !entry) {
          // Hydrating a fetched tree would adopt the server DOM.
          // The server HTML is hydrated inert with an unused nonce, and fetched again once mounted.
          const key = islandKey.value
          const { domToVNode } = await import('./vnode/client')
          if (deferNewer(domToVNode)) { return }
          tree!.value = domToVNode(el, { nonce: createMarkerNonce() })
          // The server HTML is kept on a failed fetch only for the props it was rendered with.
          inert = islandKey.value === key
          return
        }
        // Read before the import, so a source changed meanwhile cannot give the server HTML another policy.
        const remote = remoteComponentIslands ? remoteOf(props, entry) : undefined
        const { domToVNode, outerHTMLOf } = await import('./vnode/client')
        if (deferNewer(domToVNode)) { return }
        // The entry is reused as a response when the island mounts again, with the HTML captured here.
        entry.nonce = markerNonces.nonce
        entry.nonces = markerNonces.nonces
        entry.html = stripIslandScopeId(outerHTMLOf(el, markerNonces.nonce), props.scopeId)
        tree!.value = domToVNode(el, { ...markerNonces, slots, remote })
      }
      : undefined)

    if (import.meta.server && error.value) {
      error.value = isNuxtError(error.value) ? error.value : createError({ status: 500 })
      nuxtApp.payload.data[errorKey] = error.value
    }

    return () => {
      if (import.meta.server && serverIsland!.value?.html && !error.value) {
        return renderIslandSlots(serverIsland!.value.html, serverIsland!.value.markers, slots, Boolean(remoteComponentIslands && props.source))
      }
      if (import.meta.client && tree!.value && (!error.value || inert)) {
        return tree!.value
      }
      return slots.fallback?.({ error: error.value }) ?? null
    }
  },
}) as unknown as DefineSetupFnComponent<NuxtIslandProps, NuxtIslandEmits, NuxtIslandSlots>

export default NuxtIsland

function warnMissingNonces (name: string, islandKey: string): void {
  MISSING_NONCES_WARNED ??= new Set()
  if (MISSING_NONCES_WARNED.has(islandKey)) { return }
  MISSING_NONCES_WARNED.add(islandKey)
  renderDiagnostics.NUXT_E4032({ name, islandKey })
}

// HTML without any nonce of its response, as sent or rebound, can hold no marker.
// Past a few nonces, the check costs more than the payload it saves.
function holdsNonces (html: string, ...sets: MarkerNonces[]): boolean {
  return sets.some(({ nonce, nonces = [] }) => 1 + nonces.length > MAX_CHECKED_NONCES || html.includes(nonce) || nonces.some(n => html.includes(n)))
}

function reboundNoncesOf (nuxtApp: NuxtApp, islandKey: string): Map<string, string> {
  REBOUND_NONCES ??= new WeakMap()
  let islands = REBOUND_NONCES.get(nuxtApp)
  if (!islands) { REBOUND_NONCES.set(nuxtApp, islands = new Map()) }
  let rebound = islands.get(islandKey)
  if (!rebound) { islands.set(islandKey, rebound = new Map()) }
  return rebound
}

// Rules for an island fetched from another app at `source`.
// They include the chunks it may load when `dangerouslyLoadClientComponents` is set.
function remoteOf (props: Pick<NuxtIslandProps, 'source' | 'dangerouslyLoadClientComponents'>, data: Partial<NuxtIslandResponse> | undefined): RemoteIsland | undefined {
  if (!remoteComponentIslands || !props.source) { return }
  return {
    source: props.source,
    chunks: props.dangerouslyLoadClientComponents ? readChunkPaths(data?.chunks) : undefined,
  }
}
