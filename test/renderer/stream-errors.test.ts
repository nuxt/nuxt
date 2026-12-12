import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'devalue'
import { createEvent, render } from './harness'

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_SSR_STREAMING: true,
}))

const revivers = {
  NuxtError: (data: unknown) => data,
  EmptyShallowRef: () => undefined,
  EmptyRef: () => undefined,
  ShallowRef: (data: unknown) => data,
  ShallowReactive: (data: unknown) => data,
  Reactive: (data: unknown) => data,
}

/** The error a browser reads out of the payload of a document. */
function payloadError (html: string): Record<string, unknown> | undefined {
  const contents = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  return contents ? (parse(contents, revivers) as { error?: Record<string, unknown> }).error : undefined
}

const shapes = ['unhandled', 'unhandled-data', 'upstream', 'created', 'exposed'] as const

/** A render the server runtime re-enters for its error page carries the status a second way. */
function maskingShape ({ statusCode: _, ...error }: Record<string, unknown>) {
  return error
}

function renderLateFailure (shape: typeof shapes[number], streaming: boolean) {
  const path = `/late-failure-${shape}`
  return render(path, { getRouteRules: () => ({ ssr: true, streaming }) }, createEvent(path, { headers: { 'user-agent': 'Mozilla/5.0' } }))
}

describe('an error thrown after the shell has streamed', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('answers the client with the masked error rather than the thrown one', async () => {
    const { response, html } = await renderLateFailure('unhandled', true)

    expect(response.status).toBe(200)
    expect(html).toContain('window.__unhead__')
    expect(html).not.toContain('a private message')
    expect(payloadError(html)).toMatchObject({
      status: 500,
      statusText: 'Internal Server Error',
      message: 'Internal Server Error',
      data: undefined,
      fatal: false,
      unhandled: true,
    })
    expect(payloadError(html)!.url).toContain('/late-failure-unhandled')
  })

  it('masks an upstream failure, keeping only the status the response carried', async () => {
    const { html } = await renderLateFailure('upstream', true)

    expect(html).not.toContain('super-secret')
    expect(html).not.toContain('internal-api')
    expect(payloadError(html)).toMatchObject({
      status: 502,
      statusText: 'Bad Gateway',
      message: 'Bad Gateway',
      data: undefined,
      unhandled: true,
    })
  })

  it('keeps the details of an error the app raised deliberately', async () => {
    const { html } = await renderLateFailure('exposed', true)

    expect(html).toContain('nothing here')
    expect(payloadError(html)).toMatchObject({
      status: 404,
      statusText: 'Not Found',
      message: 'nothing here',
      data: { hint: 'visible' },
    })
  })

  it.each(shapes)('sends the payload error a buffered render sends for the same %s error', async (shape) => {
    const streamed = await renderLateFailure(shape, true)
    const buffered = await renderLateFailure(shape, false)

    expect(streamed.html).toContain('window.__unhead__')
    expect(buffered.html).not.toContain('window.__unhead__')
    expect(maskingShape(payloadError(streamed.html)!)).toEqual(maskingShape(payloadError(buffered.html)!))
  })

  it('leaves an error an `app:error` hook cleared out of the payload', async () => {
    const path = '/late-failure-unhandled?clear-error'
    const { response, html } = await render(path, { getRouteRules: () => ({ ssr: true, streaming: true }) }, createEvent(path, { headers: { 'user-agent': 'Mozilla/5.0' } }))

    expect(response.status).toBe(200)
    expect(html).toContain('window.__unhead__')
    expect(payloadError(html)).toBeUndefined()
  })

  it('carries a masked error when the render fails outside the component tree', async () => {
    const path = '/'
    const { response, html, captureError } = await render(path, {
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: ((name: string) => {
          if (name === 'render:html:close') {
            throw Object.assign(new Error('[GET] "http://internal-api:8080/secrets": 502 Bad Gateway'), {
              name: 'FetchError',
              status: 502,
              statusText: 'Bad Gateway',
              data: { token: 'super-secret' },
            })
          }
        }) as never,
      }),
    }, createEvent(path, { headers: { 'user-agent': 'Mozilla/5.0' } }))

    expect(response.status).toBe(200)
    expect(captureError).toHaveBeenCalledTimes(1)
    expect(html).not.toContain('super-secret')
    expect(html).not.toContain('internal-api')
    expect(payloadError(html)).toMatchObject({
      status: 502,
      statusText: 'Bad Gateway',
      message: 'Bad Gateway',
      data: undefined,
    })
  })

  it('keeps the details of an error in development', async () => {
    vi.stubGlobal('__TEST_DEV__', true)

    const { html } = await renderLateFailure('unhandled-data', true)
    const error = payloadError(html)!

    expect(error.message).toBe('a private message')
    expect(error.data).toEqual({ token: 'super-secret' })
    expect(error.stack).toBeTypeOf('string')
  })
})
