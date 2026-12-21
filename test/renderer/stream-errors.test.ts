import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, defineComponent, h } from 'vue'
import type { NuxtSSRContext } from '../../packages/nuxt/src/app/types.ts'
import { createNuxtRenderer } from '../../packages/nuxt/src/runtime/server/renderer/index.ts'
import { createRendererInstance } from '../../packages/nuxt/src/runtime/server/renderer/instance.ts'

import { captureConsole } from '../capture-console.ts'
import { createEvent, options, payloadError, render } from './harness'

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_SSR_STREAMING: true,
}))

const shapes = ['unhandled', 'unhandled-data', 'upstream', 'created', 'exposed'] as const

/** A render the server runtime re-enters for its error page carries the status a second way. */
function maskingShape ({ statusCode: _, ...error }: Record<string, unknown>) {
  return error
}

function renderLateFailure (shape: typeof shapes[number], streaming: boolean) {
  const path = `/late-failure-${shape}`
  return render(path, { getRouteRules: () => ({ ssr: true, streaming }) }, createEvent(path, { headers: { 'user-agent': 'Mozilla/5.0' } }))
}

describe('a replacement error while a payload error is masked', () => {
  /** Thrown by the closing hook: a plain object, which the payload could serialise verbatim. */
  const closingError = { status: 502, statusText: 'Bad Gateway', privateMarker: 'super-secret' } as unknown as NonNullable<NuxtSSRContext['payload']['error']>

  /** A page that retains a late error, then a `render:html:close` hook that throws a plain object. */
  async function renderClosingFailure (onAppError: (ssrContext: NuxtSSRContext, error: unknown) => void) {
    const instance = createRendererInstance({
      ...options,
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: ((name: string) => {
          if (name === 'render:html:close') { throw closingError }
        }) as never,
      }),
    })
    instance.getServerApp = () => Promise.resolve((ssrContext: NuxtSSRContext) => {
      ssrContext.nuxt = {
        hooks: {
          callHook: (name: string, error: unknown) => {
            if (name !== 'app:error' || error !== closingError) { return }
            onAppError(ssrContext, error)
          },
        },
      } as unknown as NuxtSSRContext['nuxt']
      const Late = defineComponent({
        async setup () {
          await new Promise(resolve => setTimeout(resolve, 10))
          ssrContext.payload.error = { status: 503, statusText: 'Service Unavailable', message: 'the render failed' } as NonNullable<NuxtSSRContext['payload']['error']>
          return () => h('p', 'late')
        },
      })
      return Promise.resolve(createSSRApp({ render: () => h('div', [h('span', 'shell'), h(Late)]) }))
    })
    const response = await createNuxtRenderer(instance).fetch(createEvent('/', { headers: { 'user-agent': 'Mozilla/5.0' } }))
    return response.text()
  }

  it('masks an error an `app:error` listener replaces the payload error with', async () => {
    const html = await renderClosingFailure((ssrContext) => {
      ssrContext.payload.error = closingError
    })

    expect(html).not.toContain('super-secret')
    expect(payloadError(html)).toMatchObject({ status: 502, statusText: 'Bad Gateway', message: 'Bad Gateway' })
  })

  it('masks an error that reaches the payload once a listener has cleared the earlier one', async () => {
    const html = await renderClosingFailure((ssrContext) => {
      ssrContext.payload.error = undefined
    })

    expect(html).not.toContain('super-secret')
    expect(payloadError(html)).toMatchObject({ status: 502, statusText: 'Bad Gateway', message: 'Bad Gateway' })
  })

  it('keeps the error it already masked when a listener leaves it in place', async () => {
    const html = await renderClosingFailure(() => {})

    expect(html).not.toContain('super-secret')
    expect(payloadError(html)).toMatchObject({ status: 503, statusText: 'Service Unavailable', message: 'Service Unavailable' })
  })
})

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

  it('keeps the render frame active until a streamed render finishes', async () => {
    let release!: () => void
    const afterStream = new Promise<void>((r) => { release = r })
    let nestedStatus: number | undefined
    let detached: Promise<Response> | undefined
    let closeHooks = 0
    const browserInit = { headers: { 'user-agent': 'Mozilla/5.0' } }
    const renderer = createNuxtRenderer({
      ...options,
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:html:close' && ++closeHooks === 1) {
            await Promise.resolve()
            const sub = await renderer.fetch(createEvent('/', browserInit))
            nestedStatus = sub.status
            detached = afterStream.then(() => renderer.fetch(createEvent('/', browserInit)))
          }
        },
      }),
    })

    const response = await renderer.fetch(createEvent('/', browserInit))
    await response.text()

    expect(response.status).toBe(200)
    expect(nestedStatus).toBe(508)
    expect(closeHooks).toBe(1)

    release()
    const followUp = await detached!
    await followUp.text()
    expect(followUp.status).toBe(200)
  })

  it('keeps the error frame active until a streamed `/__nuxt_error` render finishes', async () => {
    let nestedError: unknown
    const browserInit = { headers: { 'user-agent': 'Mozilla/5.0' } }
    const renderer = createNuxtRenderer({
      ...options,
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:html:close' && nestedError === undefined) {
            await Promise.resolve()
            const sub = createEvent('/__nuxt_error', browserInit)
            ;(sub.context as { nuxt?: Record<string, unknown> }).nuxt = { '~rendering-error': true }
            nestedError = await renderer.fetch(sub).catch(error => error)
          }
        },
      }),
    })

    const outer = createEvent('/__nuxt_error', browserInit)
    ;(outer.context as { nuxt?: Record<string, unknown> }).nuxt = { '~rendering-error': true }
    const response = await renderer.fetch(outer)
    await response.text()

    expect(response.status).toBe(200)
    expect(nestedError).toMatchObject({ status: 404, statusText: 'Page Not Found: /__nuxt_error' })
  })

  it('keeps the render frame active when a streamed response is cancelled while a closing hook is pending', async () => {
    const logs = captureConsole()
    try {
      let hookEntered!: () => void
      const entered = new Promise<void>((r) => { hookEntered = r })
      let resumeHook!: () => void
      const allowContinue = new Promise<void>((r) => { resumeHook = r })
      let nestedStatus: number | undefined
      let hookDone!: () => void
      const finished = new Promise<void>((r) => { hookDone = r })
      const browserInit = { headers: { 'user-agent': 'Mozilla/5.0' } }
      let closeHooks = 0

      const renderer = createNuxtRenderer({
        ...options,
        getRouteRules: () => ({ ssr: true, streaming: true }),
        hooks: () => ({
          callHook: async (name, ..._args) => {
            if (name === 'render:html:close' && ++closeHooks === 1) {
              hookEntered()
              await allowContinue
              const sub = await renderer.fetch(createEvent('/', browserInit))
              nestedStatus = sub.status
              hookDone()
            }
          },
        }),
      })

      const response = await renderer.fetch(createEvent('/', browserInit))
      await entered
      await response.body!.cancel()
      resumeHook()
      await finished

      expect(nestedStatus).toBe(508)
      await vi.waitFor(() => expect(logs.codes()).toEqual(['NUXT_E8009']))
    } finally {
      logs.restore()
    }
  })
})
