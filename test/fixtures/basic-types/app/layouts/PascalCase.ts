import { defineComponent, h } from 'vue'

export default defineComponent({
  setup: (_props, { slots }) => () => h('div', slots.default?.()),
})
