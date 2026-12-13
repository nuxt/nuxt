import { defineComponent } from 'vue'
import type { PropType, Slots, VNode } from 'vue'
import { ownSlots, renderScopedSlot } from './utils/render-slots'
import { cloneVNodes } from './vnode/dom-walker'

/**
 * Renders a page slot at an island's slot placeholder. `renderSlot` needs a rendering instance,
 * which the DOM walk does not have, so the walk creates this component instead.
 */
export default /* @__PURE__ */ defineComponent({
  name: 'NuxtIslandSlotPlaceholder',
  props: {
    islandSlots: Object as PropType<Slots>,
    name: {
      type: String,
      required: true,
    },
    slotProps: Object as PropType<Record<string, any> | null>,
    fallback: Array as PropType<VNode[]>,
    slotScopeId: String,
  },
  setup (props) {
    return () => {
      const fallback = props.fallback
      return renderScopedSlot(ownSlots(props.islandSlots, props.name), props.name, props.slotProps ?? {}, fallback && (() => cloneVNodes(fallback)), props.slotScopeId)
    }
  },
})
