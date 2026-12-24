/**
 * Named-export stub for `#build/pages`, used only via `paths` in
 * `tsconfig.build.json` while emitting this package's declarations. The
 * generated `pages.mjs` re-exports these from `vue-router`.
 */
import type { onBeforeRouteLeave as _onBeforeRouteLeave, onBeforeRouteUpdate as _onBeforeRouteUpdate } from 'vue-router'

export { START_LOCATION, parseQuery, stringifyQuery, useRoute } from 'vue-router'
export declare const onBeforeRouteLeave: typeof _onBeforeRouteLeave | undefined
export declare const onBeforeRouteUpdate: typeof _onBeforeRouteUpdate | undefined
