import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'

import OgCard from './OgCard.vue'

export function render () {
  return renderToString(createSSRApp(OgCard))
}
