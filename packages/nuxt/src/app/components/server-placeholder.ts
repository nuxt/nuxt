import { createCommentVNode, defineComponent } from 'vue'
import type { DefineSetupFnComponent } from 'vue'

const ServerPlaceholder = defineComponent({
  name: 'ServerPlaceholder',
  render () {
    return createCommentVNode('placeholder')
  },
}) as unknown as DefineSetupFnComponent<{}>

export default ServerPlaceholder
