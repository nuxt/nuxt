import type { DefineSetupFnComponent, PropType, SlotsType, VNode } from 'vue'
import { defineComponent, getCurrentInstance, onMounted, shallowRef, toRaw, useId, watch } from 'vue'
import type { NuxtAppLiterals, NuxtIslandResponse } from '#app/types'
import { type NuxtApp, useNuxtApp } from '#app/nuxt'
import { createError, isNuxtError } from '#app/composables/error'
import { useIslandFetch } from '#app/components/island-fetch'
import { withIslandScopeId } from '#app/components/utils'
import { renderDiagnostics } from '#app/diagnostics/render'
import type { RemoteIsland } from './vnode/dom-walker'
import { domToVNode, outerHTMLOf } from './vnode/dom-to-vnode'
import { htmlToVNode } from './vnode/html-to-vnode'
import {
  type MarkerNonces,
  type MarkerSet,
  createMarkerNonce,
  createMarkerSet,
  readMarkerNonces,
  rebindMarkers,
} from './utils/markers'
import { readChunkPaths, readRemoteResponse } from './utils/remote'
import { renderIslandSlots } from './utils/render-slots'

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
/**
 * Fresh nonce for each response nonce (see `rebindMarkerNonces`), per Nuxt app and island key.
 * Keying by island stops a response that copies another island's public nonce
 * from receiving that island's fresh nonce.
 */
const REBOUND_NONCES = new WeakMap<NuxtApp, Map<string, Map<string, string>>>()
const MISSING_NONCES_WARNED = new Set<string>()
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
    const serverIsland = shallowRef<{ html: string, markers: MarkerSet } | undefined>()
    const tree = shallowRef<VNode | undefined>()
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
        const data: Partial<NuxtIslandResponse> = chunks && remoteOf(props, { chunks })?.chunks ? { ...rest, chunks } : rest
        const revive: Partial<NuxtIslandResponse> = {}
        if (data.head) { revive.head = data.head }
        if (data.chunks) { revive.chunks = data.chunks }
        return { revive, data: import.meta.server ? data : { ...data, html, nonce, nonces } }
      },
      apply: (res) => {
        if (typeof res.html !== 'string') {
          throw createError({ status: 500, statusText: `Island ${props.name} response has no HTML` })
        }
        const remote = remoteOf(props, res)
        const markerNonces = readMarkerNonces(res, !!remote)
        if (!markerNonces) {
          throw createError({ status: 500, statusText: `Island ${props.name} response has no valid marker nonce` })
        }
        const html = withIslandScopeId(res.html, props.scopeId)
        if (import.meta.server) {
          const { html: boundHtml, ...bound } = rebindMarkers(html, markerNonces, reboundNoncesOf(nuxtApp, islandKey.value))
          const islands = nuxtApp.ssrContext?.islands
          if (islands && !remote && islands.markers.nonce !== markerNonces.nonce) {
            for (const nonce of [bound.nonce, ...bound.nonces ?? []]) { islands.nested.add(nonce) }
            Object.assign(islands.chunks, res.chunks)
          }
          serverIsland.value = { html: boundHtml, markers: createMarkerSet(bound.nonce) }
          // The only nonces the client hydrates this HTML with (see `islandNonces`).
          nuxtApp.payload.islandNonces ||= {}
          nuxtApp.payload.islandNonces[islandKey.value] = holdsNonces(boundHtml, markerNonces, bound) ? bound : 0
        } else {
          tree.value = htmlToVNode(html, { ...markerNonces, previous: tree.value, slots, remote })
          inert = false
        }
      },
    })

    // Set while the tree is the server HTML hydrated inert, which is fetched again once mounted.
    // That HTML is still a whole render of the island, so it stays on screen if the fetch fails.
    let inert = false
    if (import.meta.client) {
      watch(error, (value) => { if (value && !inert) { tree.value = undefined } })
      onMounted(() => { if (inert) { fetchComponent(true) } })
    }

    expose({
      refresh: () => fetchComponent(true),
    })

    await load(() => {
      const serverError = toRaw(nuxtApp.payload.data[errorKey])
      if (serverError) {
        error.value = serverError
        return
      }
      // Only the inline payload always comes from the render of this HTML.
      const stored = toRaw(nuxtApp.payload.islandNonces)?.[islandKey.value]
      // HTML without markers hydrates with a nonce no comment carries.
      const markerNonces = stored === 0 ? { nonce: createMarkerNonce() } : readMarkerNonces(stored, false)
      const entry = toRaw(nuxtApp.payload.data[islandKey.value])
      if (import.meta.dev && !markerNonces) { warnMissingNonces(props.name, islandKey.value) }
      const el = instance.vnode.el as Node
      if (!markerNonces || !entry) {
        // Hydrating a fetched tree would adopt the server DOM, so the server HTML is hydrated inert
        // with a nonce no marker carries, and fetched again once mounted.
        tree.value = domToVNode(el, { nonce: createMarkerNonce() })
        inert = true
        return
      }
      // The entry is reused as a response when the island mounts again,
      // with the HTML captured here.
      entry.nonce = markerNonces.nonce
      entry.nonces = markerNonces.nonces
      entry.html = outerHTMLOf(el, markerNonces.nonce)
      tree.value = domToVNode(el, { ...markerNonces, slots, remote: remoteOf(props, entry) })
    })

    if (import.meta.server && error.value) {
      error.value = isNuxtError(error.value) ? error.value : createError({ status: 500 })
      nuxtApp.payload.data[errorKey] = error.value
    }

    return () => {
      const island = serverIsland.value
      if (import.meta.server && island?.html && !error.value) {
        return renderIslandSlots(island.html, island.markers, slots)
      }
      if (import.meta.client && tree.value && (!error.value || inert)) {
        return tree.value
      }
      return slots.fallback?.({ error: error.value }) ?? null
    }
  },
}) as unknown as DefineSetupFnComponent<NuxtIslandProps, NuxtIslandEmits, NuxtIslandSlots>

export default NuxtIsland

function warnMissingNonces (name: string, islandKey: string): void {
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
  let islands = REBOUND_NONCES.get(nuxtApp)
  if (!islands) { REBOUND_NONCES.set(nuxtApp, islands = new Map()) }
  let rebound = islands.get(islandKey)
  if (!rebound) { islands.set(islandKey, rebound = new Map()) }
  return rebound
}

/**
 * Rules for an island fetched from another app at `source`, including the chunks it may load
 * when `dangerouslyLoadClientComponents` is set.
 */
function remoteOf (props: Pick<NuxtIslandProps, 'source' | 'dangerouslyLoadClientComponents'>, data: Partial<NuxtIslandResponse> | undefined): RemoteIsland | undefined {
  if (!remoteComponentIslands || !props.source) { return }
  return {
    source: props.source,
    chunks: props.dangerouslyLoadClientComponents ? readChunkPaths(data?.chunks) : undefined,
  }
}
