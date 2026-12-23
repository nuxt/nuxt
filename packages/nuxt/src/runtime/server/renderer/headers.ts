import { NUXT_CSP } from 'nuxt/internal/renderer-config'

const CSP_HEADER_NAMES = ['content-security-policy', 'content-security-policy-report-only']

/**
 * The CSP headers of a response, read with `read`, that the app or a middleware set rather than
 * Nuxt's renderer. A page rendered on another event, such as an error page, must not replace them.
 *
 * @internal
 */
export function appCspHeaders (read: (name: string) => string | null | undefined, context: object | undefined): Array<[name: string, value: string]> {
  if (!NUXT_CSP) { return [] }
  const written = (context as { nuxt?: { '~cspHeaderWritten'?: Record<string, string> } } | undefined)?.nuxt?.['~cspHeaderWritten']
  const headers: Array<[string, string]> = []
  for (const name of CSP_HEADER_NAMES) {
    const value = read(name)
    if (value && written?.[name] !== value) {
      headers.push([name, value])
    }
  }
  return headers
}

/**
 * Layer `overlay` onto `base`, appending `set-cookie` values `base` lacks.
 *
 * @internal
 */
export function mergeHeaders (base: Headers, overlay: Headers): Headers {
  for (const [name, value] of overlay) {
    if (name === 'set-cookie') { continue }
    base.set(name, value)
  }
  const cookies = overlay.getSetCookie()
  if (cookies.length) {
    const existing = new Set(base.getSetCookie())
    for (const cookie of cookies) {
      if (!existing.has(cookie)) {
        base.append('set-cookie', cookie)
      }
    }
  }
  return base
}
