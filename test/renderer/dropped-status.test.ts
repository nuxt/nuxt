import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'devalue'

import { createEvent, render } from './harness'
import type { NuxtRendererOptions } from '../../packages/nuxt/src/runtime/server/renderer/index.ts'

// the NUXT_E8020 catalog entry is built only when `import.meta.dev` is true, so the dev flag has
// to be in place before the renderer module is loaded
vi.hoisted(() => {
  ;(globalThis as { __TEST_DEV__?: boolean }).__TEST_DEV__ = true
})

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_SSR_STREAMING: true,
}))

function streamedPayload (html: string): { error?: { status?: number } } {
  const json = /data-nuxt-data="nuxt-app"[^>]*id="__NUXT_DATA__">([\s\S]*?)<\/script>/.exec(html)?.[1]
  return parse(json!, { ShallowReactive: (value: unknown) => value, NuxtError: (value: unknown) => value })
}

function reports (warn: { mock: { calls: unknown[][] } }, code: string): string[] {
  return warn.mock.calls.map(args => args.join(' ')).filter(message => message.includes(code))
}

describe('a dropped error status in a streamed render', () => {
  const streamed = (path: string, overrides?: Partial<NuxtRendererOptions>) =>
    render(path, { getRouteRules: () => ({ ssr: true, streaming: true }), ...overrides }, createEvent(path, { headers: { 'user-agent': 'Mozilla/5.0' } }))

  const throwsOnClose = (error: unknown): Partial<NuxtRendererOptions> => ({
    hooks: () => ({
      callHook: ((name: string) => {
        if (name === 'render:html:close') { throw error }
      }) as never,
    }),
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reports the status of an error the response had no chance to carry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { response, html } = await streamed('/late-throws')

    expect(response.status).toBe(200)
    expect(streamedPayload(html).error?.status).toBe(404)

    const reported = reports(warn, 'NUXT_E8020')
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('`/late-throws`')
    expect(reported[0]).toContain('404')
    expect(reported[0]).toContain('200')
  })

  it.each([
    ['carrying no status', new Error('closing the document failed'), 500],
    ['carrying a statusCode', Object.assign(new Error('the document is gone'), { statusCode: 410 }), 410],
  ])('reports the error %s that aborts the stream after the shell is flushed', async (_, thrown, status) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { response } = await streamed('/', throwsOnClose(thrown))

    expect(response.status).toBe(200)
    const reported = reports(warn, 'NUXT_E8020')
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain(String(status))
    expect(reported[0]).toContain('200')
  })

  it('reports a dropped status once when the page error and a closing hook both land after the shell', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { response } = await streamed('/late-throws', throwsOnClose(new Error('closing the document failed')))

    expect(response.status).toBe(200)
    const reported = reports(warn, 'NUXT_E8020')
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('404')
  })

  it('closes the document when the error carries headers that cannot be sent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const thrown = Object.assign(new Error('closing the document failed'), { statusCode: 410, headers: { 'bad header': 'x' } })

    const { response, html } = await streamed('/', throwsOnClose(thrown))

    expect(response.status).toBe(200)
    expect(html.trimEnd()).toMatch(/<\/body><\/html>$/)
    const reported = reports(warn, 'NUXT_E8020')
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('410')
  })

  it('does not report a status a chunk hook set before the response was created', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const event = createEvent('/late-throws', { headers: { 'user-agent': 'Mozilla/5.0' } })

    const { response } = await render('/late-throws', {
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: ((name: string, context: { index?: number }) => {
          if (name === 'render:html:chunk' && context.index === 0) {
            (event.res as { status?: number }).status = 404
          }
        }) as never,
      }),
    }, event)

    expect(response.status).toBe(404)
    expect(reports(warn, 'NUXT_E8020')).toHaveLength(0)
  })

  it('closes the document when reading the error status throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const thrown = new Error('closing the document failed')
    Object.defineProperty(thrown, 'status', {
      get () {
        throw new Error('status getter failed')
      },
    })

    const { response, html } = await streamed('/', throwsOnClose(thrown))

    expect(response.status).toBe(200)
    expect(html.trimEnd()).toMatch(/<\/body><\/html>$/)
    expect(reports(warn, 'NUXT_E8020')).toHaveLength(0)
  })

  it('does not report an error the app clears in an `app:error` hook', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { response, html } = await streamed('/late-throws?clear-error')

    expect(response.status).toBe(200)
    expect(streamedPayload(html).error).toBeUndefined()
    expect(reports(warn, 'NUXT_E8020')).toHaveLength(0)
  })

  it('does not report an error the app raises before the shell is sent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { response } = await streamed('/throws')

    expect(response.status).toBe(503)
    expect(reports(warn, 'NUXT_E8020')).toHaveLength(0)
  })
})
