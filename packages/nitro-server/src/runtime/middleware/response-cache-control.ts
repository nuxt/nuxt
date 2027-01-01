import { defineMiddleware } from 'nitro/h3'

import { keepResponseCacheControl } from '../utils/cache-control'

/** Does for handlers defined with h3 what `defineHandler` from `nuxt/server` does for its own. */
const middleware: ReturnType<typeof defineMiddleware> = defineMiddleware((event, next) => keepResponseCacheControl(event, next))

export default middleware
