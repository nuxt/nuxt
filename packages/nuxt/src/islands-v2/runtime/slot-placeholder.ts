import { defineComponent } from 'vue'
import type { PropType, Slots, VNode } from 'vue'
import { NO_SLOTS, ownSlots, renderScopedSlot } from './utils/render-slots'
import { cloneVNodes } from './vnode/dom-walker'

// Renders a page slot at an island's slot placeholder.
// `renderSlot` needs a rendering instance the DOM walk lacks, so the walk creates this component.
export default /* @__PURE__ */ defineComponent({
  name: 'NuxtIslandSlotPlaceholder',
  props: {
    pageSlots: Function as PropType<() => Slots | undefined>,
    name: {
      type: String,
      required: true,
    },
    slotProps: Object as PropType<Record<string, any> | null>,
    fallback: {
      type: Function as PropType<(filled: boolean) => VNode[]>,
      required: true,
    },
    slotScopeId: String,
  },
  setup (props) {
    return () => {
      const slots = ownSlots(props.pageSlots?.(), props.name)
      return renderScopedSlot(slots, props.name, props.slotProps ?? {}, () => cloneVNodes(props.fallback(slots !== NO_SLOTS)), props.slotScopeId)
    }
  },
})
