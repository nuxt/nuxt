import type { RendererContext } from 'vue-bundle-renderer/runtime'
import { normalizeViteManifest } from 'vue-bundle-renderer'

import { getRequestState } from './runtime'
import type { RendererEvent } from './runtime'

/**
 * Patch the dev SSR manifest with the CSS modules a dev integration recorded
 * for this request (`event.context.nuxt['~devClientCss']`), so
 * `getRequestDependencies` emits the right `<link>`s / inline styles.
 *
 * in dev the SSR manifest has no per-request CSS, so we attach the modules
 * to the `@vite/client` entry, which `getRequestDependencies` always resolves.
 */
export function patchDevClientCss (event: RendererEvent, rendererContext: RendererContext): void {
  const css = getRequestState(event)?.['~devClientCss']
  if (!css?.length) { return }

  const current = rendererContext.manifest
  const entry = current?.['@vite/client']
  if (!entry || isSameList(entry.css, css)) { return }

  rendererContext.updateManifest(normalizeViteManifest({ ...current, '@vite/client': { ...entry, css } }))
}

/**
 * Read the dev CSS from `event.context.nuxt['~getDevClientCss']`, when a dev
 * integration provides it, and patch it into the dev SSR manifest.
 *
 * Called before and after the app renders, so the response also links the
 * styles of modules the builder first loaded during the render.
 */
export async function refreshDevClientCss (event: RendererEvent, rendererContext: RendererContext): Promise<void> {
  const state = getRequestState(event)
  const getCss = state?.['~getDevClientCss']
  if (getCss) {
    const css = await getCss()
    if (css?.length) { state['~devClientCss'] = css }
  }
  patchDevClientCss(event, rendererContext)
}

function isSameList (a: string[] | undefined, b: string[]): boolean {
  if (a?.length !== b.length) { return false }
  for (let i = 0; i < b.length; i++) {
    if (a[i] !== b[i]) { return false }
  }
  return true
}

const QUERY_RE = /\?.*$/
const LEADING_RELATIVE_RE = /^(?:\.\.?\/)+/

/**
 * Whether a dev stylesheet belongs to one of the modules a render actually used.
 *
 * The dev CSS set is the builder's whole module graph, not a per-request subset, so
 * consumers that must not leak unrelated styles (islands) narrow it with the modules
 * Vue registered during their own render.
 */
export function isStyleOfModule (file: string, modules: Set<string> | string[]): boolean {
  const path = file.replace(QUERY_RE, '')
  for (const mod of modules) {
    const normalized = mod.replace(LEADING_RELATIVE_RE, '')
    if (normalized && (path === normalized || path.endsWith('/' + normalized))) {
      return true
    }
  }
  return false
}
