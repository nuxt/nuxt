// An island's `scopeId` prop and a slot marker's scope id must match it, as both become attributes.
export const VUE_SCOPE_ID_RE = /^data-v-[\w-]+$/

/**
 * Validate and normalize a remote island `source` URL.
 * Accepts only `http:` or `https:` URLs without credentials, query, or fragment.
 */
export function normalizeRemoteSource (source: string | undefined): string | undefined {
  if (!source || source.startsWith('//')) { return }
  let parsed: URL
  try {
    parsed = new URL(source)
  } catch {
    return
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.search || parsed.hash || parsed.username || parsed.password) {
    return
  }
  return parsed.href.replace(/\/+$/, '')
}
