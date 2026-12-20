import type { Component, DefineSetupFnComponent, defineAsyncComponent } from 'vue'
import { createVNode, defineComponent, onErrorCaptured } from 'vue'

import { useNuxtApp } from '../nuxt'
import { createError } from '../composables/error'
import { useRoute } from '../composables/router'
import { renderDiagnostics } from '../diagnostics/render'
import { findReservedRootIslandPropKey, pickDeclaredIslandProps } from '../island-props'

import { islandComponents, pageIslandRoutes, providePageIslandDepth } from '#build/components.islands'

interface IslandRendererProps {
  context: { name: string, props?: Record<string, any> }
}

const PAGE_ISLAND_PREFIX = 'page_'

const IslandRenderer = defineComponent({
  name: 'IslandRenderer',
  props: {
    context: {
      type: Object as () => { name: string, props?: Record<string, any> },
      required: true,
    },
  },
  async setup (props) {
    const name = props.context.name
    const nuxtApp = useNuxtApp()
    const ssrContext = nuxtApp.ssrContext
    const globalMixins = nuxtApp.vueApp._context.mixins
    const component = Object.hasOwn(islandComponents, name)
      ? islandComponents[name] as ReturnType<typeof defineAsyncComponent>
      : undefined

    if (!component) {
      throw createError({
        status: 404,
        statusText: `Island component not found: ${props.context.name}`,
      })
    }

    // A `.server.vue` page rendered as an island mounts the SFC directly here,
    // bypassing the `<RouterView>` chain that would normally set view depth.
    if (props.context.name.startsWith(PAGE_ISLAND_PREFIX)) {
      providePageIslandDepth(useRoute(), pageIslandRoutes[props.context.name])
    }

    onErrorCaptured((e) => {
      renderDiagnostics.NUXT_E4015({ name, cause: e })
    })

    const loader = (component as { __asyncLoader?: () => Promise<Component> }).__asyncLoader
    const resolved = loader ? await loader() : component
    const reservedKey = findReservedRootIslandPropKey(props.context.props, resolved, globalMixins)
    if (reservedKey) {
      // The detail goes to the server console; the response carries a fixed reason so it
      // cannot be used to probe which islands declare which props.
      if (import.meta.dev) {
        renderDiagnostics.NUXT_E4018({ name, key: reservedKey })
      }
      throw createError({
        status: 400,
        statusText: 'Invalid island request props',
      })
    }

    return () => {
      const islands = ssrContext?.islands
      // Legacy islands keep attribute fallthrough, which existing apps may rely on.
      const vnode = createVNode(resolved, islands ? pickDeclaredIslandProps(props.context.props, resolved, globalMixins) : { ...props.context.props, 'data-island-uid': '' })
      if (islands) { islands.root = vnode }
      return vnode
    }
  },
}) as unknown as DefineSetupFnComponent<IslandRendererProps>

export default IslandRenderer
