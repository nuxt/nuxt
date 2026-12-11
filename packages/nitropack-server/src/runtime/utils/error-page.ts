const kRenderedErrorPage = Symbol.for('nuxt.renderedErrorPage')

/** Record that the renderer responds to the request with an error page it renders itself. */
export function markRenderedErrorPage (context: object): void {
  (context as Record<symbol, unknown>)[kRenderedErrorPage] = true
}

/** Whether the renderer responded to the request with an error page it rendered itself. */
export function isRenderedErrorPage (context: object | undefined): boolean {
  return !!(context as Record<symbol, unknown> | undefined)?.[kRenderedErrorPage]
}
