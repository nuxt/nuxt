/**
 * The base URL the app runs under. Nitro resolves a relative `app.baseURL` against the root, so
 * an app configured with `./` or `./sub/` is served under `/` and `/sub/`, which is what the
 * server routes and the runtime config use.
 */
export function resolveAppBaseURL (baseURL: string): string {
  return baseURL.startsWith('./') ? baseURL.slice(1) : baseURL
}
