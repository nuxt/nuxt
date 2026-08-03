import { computed, defineComponent, h, inject, nextTick, onMounted, onUnmounted, provide, shallowReactive } from 'vue'
import type { DefineSetupFnComponent, Ref, VNode } from 'vue'
import { matchedRouteKey } from 'vue-router'
import type { RouteLocationNormalizedLoaded, RouteRecordNormalized } from 'vue-router'
import { staticRoutes } from '#build/nuxt.config.mjs'
import { renderDiagnostics } from '../diagnostics/render'
import { trackRenderedRecord } from '../diagnostics/rendered-records'
import { PageRouteSymbol } from './injections'
import { ViewTransitionStage } from './view-transition-stage'
import type { PendingViewTransition } from '../view-transitions'

interface RouteProviderProps {
  route: RouteLocationNormalizedLoaded
  vnode?: VNode
  vnodeRef?: Ref<any>
  renderKey?: string
  trackRootNodes?: boolean
  /** the matched route record this provider renders, used by dev-only render diagnostics */
  routeRecord?: RouteRecordNormalized
  stage?: PendingViewTransition
}

export type RouteProviderComponent = DefineSetupFnComponent<RouteProviderProps>

export const defineRouteProvider = (name = 'RouteProvider'): RouteProviderComponent => defineComponent({
  name,
  props: {
    route: {
      type: Object as () => RouteLocationNormalizedLoaded,
      required: true,
    },
    vnode: Object as () => VNode,
    vnodeRef: Object as () => Ref<any>,
    renderKey: String,
    trackRootNodes: Boolean,
    routeRecord: Object as () => RouteRecordNormalized,
    stage: Object as () => PendingViewTransition,
  },
  setup (props) {
    // Prevent reactivity when the page will be rerendered in a different suspense fork
    const previousKey = props.renderKey
    const previousRoute = props.route

    // Provide a reactive route within the page
    const route = {} as RouteLocationNormalizedLoaded
    for (const key in props.route) {
      // a page renders once on the server, so its route cannot change
      if (import.meta.server) {
        (route as unknown as Record<string, unknown>)[key] = previousRoute[key as keyof RouteLocationNormalizedLoaded]
        continue
      }
      Object.defineProperty(route, key, {
        get: () => previousKey === props.renderKey ? props.route[key as keyof RouteLocationNormalizedLoaded] : previousRoute[key as keyof RouteLocationNormalizedLoaded],
        enumerable: true,
      })
    }

    provide(PageRouteSymbol, shallowReactive(route))

    // in-component guards stay on the matched record until unmount, which never happens on the server
    if (import.meta.server && staticRoutes) {
      const matched = inject(matchedRouteKey, undefined)
      if (matched) {
        provide(matchedRouteKey, computed(() => {
          const record = matched.value
          return record && { ...record, leaveGuards: new Set(), updateGuards: new Set() }
        }))
      }
    }

    if (import.meta.dev && import.meta.client) {
      const record = props.routeRecord ?? props.route.matched.find(m => m.components?.default === props.vnode?.type)
      if (record) {
        onUnmounted(trackRenderedRecord(record))
      }
    }

    let vnode: VNode
    if (import.meta.dev && import.meta.client && props.trackRootNodes) {
      onMounted(() => {
        nextTick(() => {
          if (['#comment', '#text'].includes(vnode?.el?.nodeName)) {
            const filename = (vnode?.type as any)?.__file
            renderDiagnostics.NUXT_E4004({ filename })
          }
        })
      })
    }

    return () => {
      if (!props.vnode) {
        return props.vnode
      }
      if (import.meta.dev && import.meta.client) {
        vnode = h(props.vnode, { ref: props.vnodeRef })
      } else {
        vnode = h(props.vnode, { ref: props.vnodeRef })
      }

      return props.stage
        ? h(ViewTransitionStage, { session: props.stage }, { default: () => vnode })
        : vnode
    }
  },
}) as unknown as RouteProviderComponent

export const RouteProvider: RouteProviderComponent = defineRouteProvider()
