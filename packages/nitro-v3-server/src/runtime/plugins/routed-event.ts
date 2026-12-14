import { definePlugin } from 'nitro'
import type { H3Event } from 'nitro/h3'

import { keepRoutedEvent } from '../utils/routed-event'

export default definePlugin((nitroApp) => {
  nitroApp.hooks?.hook('request', event => keepRoutedEvent(event as H3Event))
})
