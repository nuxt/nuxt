import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { openAsBlob } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress } from 'node:zlib'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { HookableCore, createHooks } from 'hookable'
import { H3, HTTPError, mockEvent } from 'nitro/h3'

import { nitroCompatServerDiagnostics } from '../src/runtime/diagnostics.ts'
import { getEndedResponse, markUpstreamResponse } from '../src/runtime/ended-response.ts'
import { hasLegacyHookListener, observeLegacyHooks } from '../src/runtime/hook-registry.ts'
import { markStreamedResponse } from '../src/runtime/render-response.ts'
import { applyLegacyRenderBefore } from '../src/runtime/render-before.ts'
import { send, sendWebResponse } from '../src/runtime/h3-v1-app.ts'
import { prepareLegacyEvent } from '../src/runtime/event.ts'
import type { LegacyH3Event } from '../src/runtime/h3-v1.ts'
import plugin from '../src/runtime/hooks-plugin.ts'
import { toLegacyApp, wrapLegacyPlugin } from '../src/runtime/legacy-plugin.ts'

function createNitroApp () {
  const handlers = new Map<string, (...args: any[]) => any>()
  const hooks = {
    hook: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler),
    callHook: (name: string, ...args: any[]) => handlers.get(name)?.(...args),
  }
  const nitroApp = { hooks }
  plugin(nitroApp as any)
  return { nitroApp, hooks, handlers }
}

describe('nitro v2 runtime hook bridge', () => {
  it('hands the buffered body to `beforeResponse` and `afterResponse`', async () => {
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))
    hooks.hook('afterResponse', (_event, response) => seen.push(response.body))

    // no `content-length`: a `Response` built from a string does not carry one until the
    // runtime writes it, and its body is buffered all the same
    await handlers.get('response')!(new Response('rendered'), {})

    expect(seen).toEqual(['rendered', 'rendered'])
  })

  it('does not touch the response when nothing is listening', async () => {
    const { handlers } = createNitroApp()
    const response = new Response('rendered', { headers: { 'content-length': '8' } })
    const clone = vi.spyOn(response, 'clone')

    await handlers.get('response')!(response, {})

    expect(clone).not.toHaveBeenCalled()
  })

  it('reports a streamed body read once per hook', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => {
      seen.push(response.body, response.body)
    })

    const streamed = new Response(new ReadableStream({ start (controller) { controller.close() } }))
    markStreamedResponse(streamed)
    await handlers.get('response')!(streamed, {})
    await handlers.get('response')!(streamed, {})

    expect(seen).toEqual([undefined, undefined, undefined, undefined])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ hook: 'beforeResponse' })
    report.mockRestore()
  })

  it('hands over the body of an unmarked stream that is already complete', async () => {
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const encoder = new TextEncoder()
    const response = new Response(new ReadableStream({
      start (controller) {
        controller.enqueue(encoder.encode('in '))
        controller.enqueue(encoder.encode('hand'))
        controller.close()
      },
    }))
    await handlers.get('response')!(response, {})

    expect(seen).toEqual(['in hand'])
    expect(await response.text()).toBe('in hand')
  })

  it('does not hold an unmarked live stream until it ends', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const hooks = createHooks()
    plugin({ hooks } as any)

    let close!: () => void
    const response = new Response(new ReadableStream({
      start (controller) {
        controller.enqueue(new TextEncoder().encode('first'))
        close = () => controller.close()
      },
    }))
    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event: unknown, legacy: { body: unknown }) => { seen.push(legacy.body) })

    let settled = false
    const pending = Promise.resolve(hooks.callHook('response', response, mockEvent('http://nuxt/stream'))).then(() => { settled = true })
    await vi.waitFor(() => expect(settled).toBe(true))

    expect(seen).toEqual([undefined])
    expect(report).toHaveBeenCalledTimes(1)

    close()
    await pending
    expect(await response.text()).toBe('first')
    report.mockRestore()
  })

  it('stops reading an unmarked stream that keeps producing without yielding', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    let pulls = 0
    const chunk = new Uint8Array([120])
    const response = new Response(new ReadableStream({
      pull (controller) {
        controller.enqueue(chunk)
        if (++pulls >= 300_000) {
          controller.close()
        }
      },
    }))
    await handlers.get('response')!(response, {})

    expect(seen).toEqual([undefined])
    expect(pulls).toBeLessThan(300_000)
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })

  it('stops reading a stream that keeps producing nothing', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    let pulls = 0
    const response = new Response(new ReadableStream({
      pull (controller) {
        controller.enqueue(new Uint8Array(0))
        pulls++
      },
    }))
    await handlers.get('response')!(response, {})

    expect(seen).toEqual([undefined])
    expect(pulls).toBeLessThan(2000)
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })

  it('leaves the body of a proxied response to stream', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const event = mockEvent('http://nuxt/api/proxied')
    markUpstreamResponse(event)
    const response = new Response('from upstream', { headers: { 'content-length': '13' } })
    await handlers.get('response')!(response, event)

    expect(seen).toEqual([undefined])
    expect(await response.text()).toBe('from upstream')
    expect(report).toHaveBeenCalledWith({ hook: 'beforeResponse' })
  })

  it('does not read a body of declared length larger than it can buffer', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    let pulls = 0
    const response = new Response(new ReadableStream({
      pull (controller) {
        pulls++
        controller.enqueue(new Uint8Array(64 * 1024))
      },
    }), { headers: { 'content-length': String(4 * 1024 * 1024) } })
    await handlers.get('response')!(response, {})

    expect(seen).toEqual([undefined])
    expect(pulls).toBeLessThan(2)
    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })

  it('does not hold a body of declared length past the time it allows for one when every chunk is ready at once', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    let pulls = 0
    const response = new Response(new ReadableStream({
      pull (controller) {
        vi.setSystemTime(Date.now() + 10_000)
        controller.enqueue(new TextEncoder().encode('x'))
        if (++pulls === 100) {
          controller.close()
        }
      },
    }), { headers: { 'content-length': '100' } })
    await handlers.get('response')!(response, {})

    expect(seen).toEqual([undefined])
    expect(pulls).toBeLessThan(100)
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('leaves a body of declared length that stops arriving to stream', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const response = new Response(new ReadableStream({
      start (controller) {
        controller.enqueue(new TextEncoder().encode('first'))
      },
    }), { headers: { 'content-length': '100' } })

    const handled = handlers.get('response')!(response, {})
    await vi.advanceTimersByTimeAsync(60_000)
    await handled

    expect(seen).toEqual([undefined])
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('does not hold a body of declared length past the time it allows for one', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const response = new Response(new ReadableStream({
      start (controller) {
        const drip = () => {
          controller.enqueue(new TextEncoder().encode('x'))
          setTimeout(drip, 4000)
        }
        setTimeout(drip, 4000)
      },
    }), { headers: { 'content-length': '1000' } })

    const handled = handlers.get('response')!(response, {})
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await handled

    expect(seen).toEqual([undefined])
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('hands over the body of a response of declared length that arrives after the first turn', async () => {
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const response = new Response(new ReadableStream({
      start (controller) {
        setTimeout(() => {
          controller.enqueue(new TextEncoder().encode('late'))
          controller.close()
        }, 5)
      },
    }), { headers: { 'content-length': '4' } })
    await handlers.get('response')!(response, {})

    expect(seen).toEqual(['late'])
    expect(await response.text()).toBe('late')
  })

  it('hands over the body of a blob, a file and a file on disk returned by a handler', async () => {
    const { hooks, handlers } = createNitroApp()

    const seen = new Set<unknown>()
    hooks.hook('beforeResponse', (_event, response) => { seen.add(response.body) })

    const text = 'x'.repeat(300_000)
    const path = join(await mkdtemp(join(tmpdir(), 'nuxt-hooks-')), 'body.txt')
    await writeFile(path, text)
    const app = new H3()
      .get('/blob', () => new Blob([text]))
      .get('/file', () => new File([text], 'body.txt'))
      .get('/disk', () => openAsBlob(path))

    for (const route of ['/blob', '/file', '/disk']) {
      for (let i = 0; i < 20; i++) {
        await handlers.get('response')!(await app.fetch(new Request(`http://nuxt${route}`)), {})
      }
    }

    expect([...seen]).toEqual([text])
  })

  it('keeps reading a body of declared length until it ends, however long that takes', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const response = new Response(new ReadableStream({
      start (controller) {
        setTimeout(() => {
          controller.enqueue(new TextEncoder().encode('slo'))
          setTimeout(() => {
            controller.enqueue(new TextEncoder().encode('w'))
            controller.close()
          }, 4000)
        }, 4000)
      },
    }), { headers: { 'content-length': '4' } })

    const handled = handlers.get('response')!(response, {})
    await vi.advanceTimersByTimeAsync(8500)
    await handled

    expect(seen).toEqual(['slow'])
    expect(await response.text()).toBe('slow')
  })

  it('does not hold a response of declared length that runs past what it buffers', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    let pulls = 0
    const chunk = new Uint8Array(64 * 1024)
    const response = new Response(new ReadableStream({
      pull (controller) {
        controller.enqueue(chunk)
        pulls++
      },
    }), { headers: { 'content-length': '100' } })
    await handlers.get('response')!(response, {})

    expect(seen).toEqual([undefined])
    expect(report).toHaveBeenCalledTimes(1)
    expect(pulls).toBeLessThan(100)
    report.mockRestore()
  })

  it('responds with no body for a response without one', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8011').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    const seen: unknown[] = []
    hooks.hook('beforeResponse', (_event, response) => seen.push(response.body))

    const response = new Response(null, { status: 304, headers: { 'content-length': String(4 * 1024 * 1024) } })
    await handlers.get('response')!(response, {})

    expect(seen).toEqual([''])
    expect(report).not.toHaveBeenCalled()
    report.mockRestore()
  })

  it('reports an attempted body replacement once per hook', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    const { hooks, handlers } = createNitroApp()

    hooks.hook('beforeResponse', (_event, response) => { response.body = 'replaced' })

    await handlers.get('response')!(new Response('ok', { headers: { 'content-length': '2' } }), {})
    await handlers.get('response')!(new Response('ok', { headers: { 'content-length': '2' } }), {})

    expect(report).toHaveBeenCalledTimes(1)
    report.mockRestore()
  })

  it('warns once per hook when a v2 response hook is registered without the bridge', () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8010').mockImplementation(() => ({}) as any)
    const hooks = { hook: (_name: string, _fn: () => void) => () => {}, callHook: () => {} }
    observeLegacyHooks(hooks)

    hooks.hook('beforeResponse', () => {})
    hooks.hook('beforeResponse', () => {})
    hooks.hook('response', () => {})

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ hook: 'beforeResponse' })
    report.mockRestore()
  })

  it('stops tracking a hook once its last listener is removed', () => {
    const hooks = new HookableCore<Record<string, () => void>>()
    observeLegacyHooks(hooks)

    const listener = () => {}
    const off = hooks.hook('render:response', () => {})
    hooks.hook('render:response', listener)
    off()
    expect(hasLegacyHookListener(hooks, 'render:response')).toBe(true)

    hooks.removeHook('render:response', () => {})
    expect(hasLegacyHookListener(hooks, 'render:response')).toBe(true)

    hooks.removeHook('render:response', listener)
    expect(hasLegacyHookListener(hooks, 'render:response')).toBe(false)
  })

  it('stops tracking a `hookOnce` listener once it has run', async () => {
    const hooks = createHooks<Record<string, () => void>>()
    observeLegacyHooks(hooks)

    hooks.hookOnce('render:response', () => {})
    expect(hasLegacyHookListener(hooks, 'render:response')).toBe(true)

    await hooks.callHook('render:response')
    expect(hasLegacyHookListener(hooks, 'render:response')).toBe(false)
  })

  it('does not warn about a v2 response hook once the bridge is installed', () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8010').mockImplementation(() => ({}) as any)
    const { hooks } = createNitroApp()

    hooks.hook('beforeResponse', () => {})

    expect(report).not.toHaveBeenCalled()
    report.mockRestore()
  })

  it('applies header writes made on the event during `beforeResponse`', async () => {
    const { hooks, handlers } = createNitroApp()

    hooks.hook('beforeResponse', (event) => {
      event.res.headers.delete('x-route')
      event.res.headers.set('x-added', 'legacy')
      event.res.headers.set('x-shared', 'legacy')
      event.res.headers.append('set-cookie', 'session=1')
    })

    const response = new Response('ok', {
      headers: { 'content-length': '2', 'x-route': 'route', 'x-shared': 'route' },
    })
    const event = { res: { headers: new Headers({ 'x-route': 'route', 'x-shared': 'route' }) } }
    await handlers.get('response')!(response, event)

    expect(response.headers.get('x-route')).toBe(null)
    expect(response.headers.get('x-added')).toBe('legacy')
    expect(response.headers.get('x-shared')).toBe('legacy')
    expect(response.headers.getSetCookie()).toEqual(['session=1'])
  })

  it('leaves the response headers alone when no legacy hook wrote any', async () => {
    const { hooks, handlers } = createNitroApp()
    hooks.hook('beforeResponse', () => {})

    const response = new Response('ok', { headers: { 'content-length': '2', 'x-route': 'route' } })
    const original = [...response.headers]
    await handlers.get('response')!(response, { res: { headers: new Headers({ 'x-route': 'route' }) } })

    expect([...response.headers]).toEqual(original)
  })

  it('drops header writes from a hook that also attempts to replace the body', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const { hooks, handlers } = createNitroApp()

    hooks.hook('beforeResponse', (event, response) => {
      response.body = 'replaced'
      event.res.headers.set('Content-Type', 'text/plain')
      event.res.headers.set('X-Replaced', '1')
      event.res.headers.delete('X-Route')
      event.res.headers.append('set-cookie', 'dropped=1')
      response.response.headers.set('content-encoding', 'br')
    })

    for (let i = 0; i < 2; i++) {
      const response = new Response('original', {
        headers: [['content-type', 'text/html'], ['x-route', 'route'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']],
      })
      const event = {
        res: {
          headers: new Headers([['X-Route', 'route'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']]),
        },
      }
      await handlers.get('response')!(response, event)

      expect(await response.text()).toBe('original')
      expect(response.headers.get('content-type')).toBe('text/html')
      expect(response.headers.get('x-route')).toBe('route')
      expect(response.headers.get('x-replaced')).toBe(null)
      expect(response.headers.get('content-encoding')).toBe(null)
      expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2'])

      expect(event.res.headers.get('content-type')).toBe('text/html')
      expect(event.res.headers.get('x-route')).toBe('route')
      expect(event.res.headers.get('x-replaced')).toBe(null)
      expect(event.res.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    }

    expect(report).toHaveBeenCalledTimes(1)
  })

  it('drops the headers of a hook that compresses the body and calls `send`', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const hooks = createHooks()
    plugin({ hooks } as any)

    hooks.hook('beforeResponse', (event: any) => { event.res.headers.set('x-kept', '1') })
    for (const hook of ['beforeResponse', 'afterResponse']) {
      hooks.hook(hook, async (event: any, response: any) => {
        event.res.headers.set('vary', 'Accept-Encoding')
        event.res.headers.delete('content-length')
        event.res.headers.set('content-encoding', 'br')
        send(event, await promisify(brotliCompress)(response.body))
      })
    }

    const event = mockEvent('http://localhost/')
    const response = new Response('<html></html>', { headers: { 'content-type': 'text/html', 'content-length': '13' } })
    await hooks.callHook('response', response, event)

    expect(await response.text()).toBe('<html></html>')
    for (const headers of [response.headers, event.res.headers]) {
      expect(Object.fromEntries(headers)).toEqual({ 'content-type': 'text/html', 'content-length': '13', 'x-kept': '1' })
    }
    expect(getEndedResponse(event)).toBeUndefined()
    expect(report.mock.calls).toEqual([[{ hook: 'beforeResponse' }], [{ hook: 'afterResponse' }]])
  })

  it('keeps cookies a hook adds to both the event and the response', async () => {
    const { hooks, handlers } = createNitroApp()
    hooks.hook('beforeResponse', (event, response) => {
      event.res.headers.append('set-cookie', 'event=1')
      response.response.headers.append('set-cookie', 'response=1')
    })

    const response = new Response('original', { headers: [['set-cookie', 'a=1']] })
    const event = { res: { headers: new Headers() } }
    await handlers.get('response')!(response, event)

    expect(response.headers.getSetCookie().sort()).toEqual(['a=1', 'event=1', 'response=1'])
    expect(event.res.headers.getSetCookie().sort()).toEqual(['a=1', 'event=1', 'response=1'])
  })

  it('restores event state between `beforeResponse` and `afterResponse` in both directions', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })

    {
      const hooks = createHooks()
      plugin({ hooks } as any)
      let seenAfter: Record<string, unknown> | undefined
      hooks.hook('beforeResponse', (event: any, response: any) => {
        response.body = 'replaced'
        event.res.headers.set('content-encoding', 'br')
        event.res.headers.delete('x-route')
        event.res.headers.append('set-cookie', 'dropped=1')
      })
      hooks.hook('afterResponse', (event: any, response: any) => {
        seenAfter = {
          body: response.body,
          encoding: event.res.headers.get('content-encoding'),
          route: event.res.headers.get('x-route'),
          cookies: event.res.headers.getSetCookie(),
        }
        event.res.headers.set('x-after', '1')
        event.res.headers.append('set-cookie', 'kept=1')
      })

      const response = new Response('original', {
        headers: [['content-type', 'text/html'], ['x-route', 'route'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']],
      })
      const event = {
        res: {
          headers: new Headers([['x-route', 'route'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']]),
        },
      }
      await hooks.callHook('response', response, event)

      expect(seenAfter).toEqual({
        body: 'original',
        encoding: null,
        route: 'route',
        cookies: ['a=1', 'b=2'],
      })
      expect(await response.text()).toBe('original')
      expect(response.headers.get('content-encoding')).toBe(null)
      expect(response.headers.get('x-route')).toBe('route')
      expect(response.headers.get('x-after')).toBe('1')
      expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2', 'kept=1'])
    }

    {
      const hooks = createHooks()
      plugin({ hooks } as any)
      hooks.hook('beforeResponse', (event: any) => {
        event.res.headers.set('x-before', '1')
      })
      hooks.hook('afterResponse', (event: any, response: any) => {
        response.body = 'replaced'
        event.res.headers.set('x-after-dropped', '1')
        event.res.headers.delete('x-before')
      })

      const response = new Response('original', { headers: { 'content-type': 'text/html' } })
      const event = { res: { headers: new Headers() } }
      await hooks.callHook('response', response, event)

      expect(response.headers.get('x-before')).toBe('1')
      expect(response.headers.get('x-after-dropped')).toBe(null)
      expect(event.res.headers.get('x-before')).toBe('1')
      expect(event.res.headers.get('x-after-dropped')).toBe(null)
    }
  })

  it('isolates body-replacement rollback per listener in the same hook', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })

    // valid listener first, replacer second
    {
      const hooks = createHooks()
      plugin({ hooks } as any)
      const removable = (event: any) => { event.res.headers.set('x-removed', '1') }
      hooks.hook('beforeResponse', removable)
      hooks.removeHook('beforeResponse', removable)
      hooks.hook('beforeResponse', (event: any) => {
        event.res.headers.set('x-valid', '1')
      })
      hooks.hook('beforeResponse', (event: any, response: any) => {
        response.body = 'replaced'
        event.res.headers.set('content-encoding', 'br')
        event.res.headers.delete('x-valid')
      })

      const response = new Response('original', { headers: { 'content-type': 'text/html' } })
      const event = { res: { headers: new Headers() } }
      await hooks.callHook('response', response, event)

      expect(response.headers.get('x-removed')).toBe(null)
      expect(response.headers.get('x-valid')).toBe('1')
      expect(response.headers.get('content-encoding')).toBe(null)
    }

    // replacer first, valid listener second
    {
      const hooks = createHooks()
      plugin({ hooks } as any)
      let seenBody: unknown
      hooks.hook('beforeResponse', (event: any, response: any) => {
        response.body = 'replaced'
        event.res.headers.set('content-encoding', 'br')
      })
      hooks.hook('beforeResponse', (event: any, response: any) => {
        seenBody = response.body
        event.res.headers.set('x-valid', '1')
      })

      const response = new Response('original', { headers: { 'content-type': 'text/html' } })
      const event = { res: { headers: new Headers() } }
      await hooks.callHook('response', response, event)

      expect(seenBody).toBe('original')
      expect(response.headers.get('x-valid')).toBe('1')
      expect(response.headers.get('content-encoding')).toBe(null)
    }
  })

  it('rolls back bridged Node ServerResponse header writes when a hook replaces the body', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const hooks = createHooks()
    plugin({ hooks } as any)

    hooks.hook('beforeResponse', (event: any, response: any) => {
      event.node.res.setHeader('content-encoding', 'br')
      event.node.res.setHeader('date', 'Thu, 01 Jan 1970 00:00:00 GMT')
      event.node.res.appendHeader('set-cookie', 'dropped=1')
      event.node.res.removeHeader('x-node-only')
      response.body = 'replaced'
    })

    let serverError: unknown
    const server = createServer((req, res) => {
      void (async () => {
        res.setHeader('x-node-only', 'keep')
        res.setHeader('set-cookie', ['a=1', 'b=2'])
        const request = new Request(`http://127.0.0.1${req.url}`)
        Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
        const event = prepareLegacyEvent(mockEvent(request)) as LegacyH3Event
        const response = new Response('original', { headers: { 'content-type': 'text/html' } })
        await hooks.callHook('response', response, event)
        const rawHeaders: string[] = []
        for (const [key, value] of response.headers) {
          rawHeaders.push(key, value)
        }
        res.writeHead(response.status, rawHeaders)
        res.end(await response.text())
      })().catch((error) => {
        serverError = error
        if (!res.headersSent) {
          res.statusCode = 500
        }
        res.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())))

    const port = (server.address() as AddressInfo).port
    const clientRes = await fetch(`http://127.0.0.1:${port}/test`)

    expect(serverError).toBeUndefined()
    expect(await clientRes.text()).toBe('original')
    expect(clientRes.headers.get('content-encoding')).toBe(null)
    expect(clientRes.headers.get('date')).not.toBe(null)
    expect(clientRes.headers.get('date')).not.toBe('Thu, 01 Jan 1970 00:00:00 GMT')
    expect(clientRes.headers.get('x-node-only')).toBe('keep')
    expect(clientRes.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
  })

  it('clears tracked listener wrappers on `clearHook` / `removeAllHooks`, preserves `beforeEach`/`afterEach` behavior, and syncs direct response header deletions', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const hooks = createHooks()
    plugin({ hooks } as any)

    // clearHook / removeAllHooks + re-register + removeHook removes the live listener
    const fn = vi.fn()
    hooks.hook('beforeResponse', fn)
    hooks.clearHook('beforeResponse')
    hooks.hook('beforeResponse', fn)
    hooks.removeHook('beforeResponse', fn)
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(false)

    hooks.hook('beforeResponse', fn)
    hooks.removeAllHooks()
    hooks.hook('beforeResponse', fn)
    hooks.removeHook('beforeResponse', fn)
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(false)

    // re-attach the bridge after removeAllHooks cleared the `response` hook too
    plugin({ hooks } as any)

    // beforeEach / afterEach see `{ body, response }` and keep their event header writes
    let seenBeforeEach: Record<string, unknown> | undefined
    hooks.beforeEach((ctx) => {
      if (ctx.name === 'beforeResponse') {
        const ev = ctx.args[0] as { res: { headers: Headers } }
        const arg = ctx.args[1] as { body: unknown, response: unknown }
        seenBeforeEach = { body: arg.body, response: arg.response }
        ev.res.headers.set('x-before-each', '1')
      }
    })
    hooks.afterEach((ctx) => {
      if (ctx.name === 'beforeResponse') {
        const ev = ctx.args[0] as { res: { headers: Headers } }
        ev.res.headers.set('x-after-each', '1')
      }
    })

    // direct append -> direct delete -> event append must not resurrect the deleted cookie
    hooks.hook('beforeResponse', (_event: any, response: any) => {
      response.response.headers.append('set-cookie', 'temporary=1')
    })
    hooks.hook('beforeResponse', (_event: any, response: any) => {
      response.response.headers.delete('set-cookie')
    })
    hooks.hook('beforeResponse', (event: any, response: any) => {
      response.body = 'replaced'
      event.res.headers.set('content-encoding', 'br')
    })
    hooks.hook('beforeResponse', (event: any) => {
      event.res.headers.append('set-cookie', 'final=1')
    })

    const response = new Response('original', { headers: { 'content-type': 'text/html' } })
    const event = { res: { headers: new Headers() } }
    await hooks.callHook('response', response, event)

    expect(fn).not.toHaveBeenCalled()
    expect(seenBeforeEach).toEqual({ body: 'original', response })
    expect(response.headers.get('x-before-each')).toBe('1')
    expect(response.headers.get('x-after-each')).toBe('1')
    expect(response.headers.get('content-encoding')).toBe(null)
    expect(response.headers.getSetCookie()).toEqual(['final=1'])
  })

  it('rolls back header writes even when a listener throws after replacing the body or assigns `undefined` on a stream', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })

    // throwing after body replacement + direct response header write
    {
      const hooks = createHooks()
      plugin({ hooks } as any)
      hooks.hook('beforeResponse', (event: any, response: any) => {
        event.res.headers.set('x-thrown', '1')
        response.response.headers.set('content-encoding', 'br')
        response.body = 'replaced'
        throw new Error('boom')
      })

      const response = new Response('original', { headers: { 'content-type': 'text/html' } })
      const event = { res: { headers: new Headers() } }
      await expect(hooks.callHook('response', response, event)).rejects.toThrow('boom')
      expect(response.headers.get('x-thrown')).toBe(null)
      expect(response.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('x-thrown')).toBe(null)
    }

    // assigning `undefined` to a streamed response body
    {
      const hooks = createHooks()
      plugin({ hooks } as any)
      hooks.hook('beforeResponse', (event: any, response: any) => {
        response.body = undefined
        event.res.headers.set('content-encoding', 'br')
      })

      const streamed = new Response(new ReadableStream({ start (controller) { controller.close() } }))
      markStreamedResponse(streamed)
      const event = { res: { headers: new Headers() } }
      await hooks.callHook('response', streamed, event)
      expect(streamed.headers.get('content-encoding')).toBe(null)
    }
  })

  it('tracks and rolls back `beforeResponse` listeners registered before `observeLegacyHooks` ran', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })

    const hooks = createHooks()
    let preRegisteredCalls = 0
    const preRegistered = (event: any, response: any) => {
      preRegisteredCalls++
      response.body = 'replaced'
      event.res.headers.set('content-encoding', 'br')
      response.response.headers.set('x-direct-bad', '1')
    }
    const off = hooks.hook('beforeResponse', preRegistered)
    plugin({ hooks } as any)

    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(true)

    const validListener = (event: any) => {
      event.res.headers.set('x-after-plugin', '1')
    }
    hooks.hook('beforeResponse', validListener)

    const response = new Response('original', { headers: { 'content-type': 'text/html' } })
    const event = { res: { headers: new Headers() } }
    await hooks.callHook('response', response, event)

    expect(preRegisteredCalls).toBe(1)
    expect(await response.text()).toBe('original')
    expect(response.headers.get('content-encoding')).toBe(null)
    expect(response.headers.get('x-direct-bad')).toBe(null)
    expect(response.headers.get('x-after-plugin')).toBe('1')
    expect(event.res.headers.get('content-encoding')).toBe(null)
    expect(report).toHaveBeenCalledTimes(1)

    off()
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(true)
    const secondResponse = new Response('original', { headers: { 'content-type': 'text/html' } })
    await hooks.callHook('response', secondResponse, { res: { headers: new Headers() } })
    expect(preRegisteredCalls).toBe(1)
    expect(secondResponse.headers.get('x-after-plugin')).toBe('1')

    hooks.removeHook('beforeResponse', validListener)
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(false)
  })

  it('rolls back header writes when `beforeEach`, `afterEach`, or an unwrapped listener replaces `payload.body`', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })

    // `beforeEach` and `afterEach` attempting body replacement around a valid listener
    {
      const hooks = createHooks()
      plugin({ hooks } as any)

      hooks.beforeEach((ctx) => {
        if (ctx.name === 'beforeResponse') {
          const ev = ctx.args[0] as { res: { headers: Headers } }
          const arg = ctx.args[1] as { body: unknown, response: Response }
          ev.res.headers.set('content-encoding', 'br')
          arg.response.headers.set('x-before-each-bad', '1')
          arg.body = 'replaced-before'
        }
      })
      hooks.afterEach((ctx) => {
        if (ctx.name === 'beforeResponse') {
          const ev = ctx.args[0] as { res: { headers: Headers } }
          const arg = ctx.args[1] as { body: unknown, response: Response }
          ev.res.headers.delete('x-valid')
          ev.res.headers.set('x-after-each-bad', '1')
          arg.response.headers.set('content-encoding', 'gzip')
          arg.body = 'replaced-after'
        }
      })
      hooks.hook('beforeResponse', (event: any, response: any) => {
        expect(response.body).toBe('original')
        expect(event.res.headers.get('content-encoding')).toBe(null)
        event.res.headers.set('x-valid', '1')
      })

      const response = new Response('original', { headers: { 'content-type': 'text/html' } })
      const event = { res: { headers: new Headers() } }
      await hooks.callHook('response', response, event)

      expect(response.headers.get('content-encoding')).toBe(null)
      expect(response.headers.get('x-before-each-bad')).toBe(null)
      expect(response.headers.get('x-after-each-bad')).toBe(null)
      expect(response.headers.get('x-valid')).toBe('1')
      expect(event.res.headers.get('x-valid')).toBe('1')
      expect(event.res.headers.get('x-after-each-bad')).toBe(null)
    }

    // unwrapped listener bypassing `hooks.hook` directly against the outer payload, including throw
    {
      let responseHandler: ((response: Response, event: unknown) => Promise<void>) | undefined
      const hooks: any = {
        hook (name: string, fn: any) {
          if (name === 'response') {
            responseHandler = fn
          }
          return () => {}
        },
        callHook (_name: string, event: any, payload: any) {
          event.res.headers.set('content-encoding', 'br')
          payload.response.headers.set('x-unwrapped', '1')
          payload.body = 'replaced'
          throw new Error('unwrapped-boom')
        },
      }
      plugin({ hooks } as any)
      hooks.hook('beforeResponse', () => {})

      const response = new Response('original', { headers: { 'content-type': 'text/html' } })
      const event = { res: { headers: new Headers() } }
      await expect(responseHandler!(response, event)).rejects.toThrow('unwrapped-boom')
      expect(response.headers.get('content-encoding')).toBe(null)
      expect(response.headers.get('x-unwrapped')).toBe(null)
      expect(event.res.headers.get('content-encoding')).toBe(null)
    }
  })

  it('does not hang when a `beforeResponse` listener awaits `pipeline` into `event.node.res`', async () => {
    const hooks = createHooks()
    plugin({ hooks } as any)

    hooks.hook('beforeResponse', async (event: any) => {
      event.node.res.setHeader('x-piped', '1')
      await pipeline(Readable.from(['piped-body']), event.node.res)
    })

    let serverError: unknown
    const server = createServer((req, res) => {
      void (async () => {
        const request = new Request(`http://127.0.0.1${req.url}`)
        Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
        const event = prepareLegacyEvent(mockEvent(request)) as LegacyH3Event
        const response = new Response('original', { headers: { 'content-type': 'text/html' } })
        await hooks.callHook('response', response, event)
        if (!res.headersSent) {
          res.end(await response.text())
        }
      })().catch((error) => {
        serverError = error
        if (!res.headersSent) {
          res.statusCode = 500
        }
        res.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())))

    const port = (server.address() as AddressInfo).port
    const clientRes = await fetch(`http://127.0.0.1:${port}/test`)

    expect(serverError).toBeUndefined()
    expect(await clientRes.text()).toBe('piped-body')
    expect(clientRes.headers.get('x-piped')).toBe('1')
  })

  it('preserves pre-observation `beforeEach` and `afterEach` unregister identity', async () => {
    const hooks = createHooks()
    let beforeCalls = 0
    let afterCalls = 0
    const offBefore = hooks.beforeEach((ctx) => {
      if (ctx.name === 'beforeResponse') {
        beforeCalls++
        ;(ctx.args[0] as { res: { headers: Headers } }).res.headers.set('x-pre-before', String(beforeCalls))
      }
    })
    const offAfter = hooks.afterEach((ctx) => {
      if (ctx.name === 'beforeResponse') {
        afterCalls++
        ;(ctx.args[0] as { res: { headers: Headers } }).res.headers.set('x-pre-after', String(afterCalls))
      }
    })
    plugin({ hooks } as any)
    hooks.hook('beforeResponse', () => {})

    const res1 = new Response('original', { headers: { 'content-type': 'text/html' } })
    await hooks.callHook('response', res1, { res: { headers: new Headers() } })
    expect(beforeCalls).toBe(1)
    expect(afterCalls).toBe(1)
    expect(res1.headers.get('x-pre-before')).toBe('1')
    expect(res1.headers.get('x-pre-after')).toBe('1')

    offBefore()
    offAfter()

    const res2 = new Response('original', { headers: { 'content-type': 'text/html' } })
    await hooks.callHook('response', res2, { res: { headers: new Headers() } })
    expect(beforeCalls).toBe(1)
    expect(afterCalls).toBe(1)
    expect(res2.headers.get('x-pre-before')).toBe(null)
    expect(res2.headers.get('x-pre-after')).toBe(null)
  })

  it('exposes the v3 response for hooks that need the real thing', async () => {
    const { hooks, handlers } = createNitroApp()
    const response = new Response('ok', { headers: { 'content-length': '2' } })

    let seen: unknown
    hooks.hook('beforeResponse', (_event, legacy) => { seen = legacy.response })
    await handlers.get('response')!(response, {})

    expect(seen).toBe(response)
  })
})

describe('nitro v2 `render:before` hook', () => {
  const page = () => vi.fn((_event: unknown) => Promise.resolve(new Response('<html>page</html>', { headers: { 'content-type': 'text/html' } })))

  it('renders the page after the listeners, with the v2 render context', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    const event = mockEvent('http://nuxt/')
    const renderPage = page()
    let seen: Record<string, unknown> | undefined
    hooks.hook('render:before', (context) => { seen = { ...context } })

    const response = await applyLegacyRenderBefore(event, hooks, renderPage, (body, init) => new Response(body, init))

    expect(seen).toEqual({ event, render: expect.any(Function), response: undefined })
    expect(renderPage).toHaveBeenCalledExactlyOnceWith(event)
    expect(await response.text()).toBe('<html>page</html>')
  })

  it('responds with the response a listener sets, without rendering the page', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    const event = prepareLegacyEvent(mockEvent('http://nuxt/')) as LegacyH3Event
    const renderPage = page()
    hooks.hook('render:before', (context) => {
      const { res } = context.event.node
      res.setHeader('location', '/fr')
      context.event.res.headers.append('set-cookie', 'i18n_redirected=fr; Path=/')
      context.response = {
        headers: { ...res.getHeaders(), 'x-redirect-by': 'render:before' },
        statusCode: 302,
        statusMessage: 'Found',
        body: '<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0; url=/fr"></head></html>',
      }
    })

    const response = await applyLegacyRenderBefore(event, hooks, renderPage, (body, init) => new Response(body, init))

    expect(renderPage).not.toHaveBeenCalled()
    expect(response.status).toBe(302)
    expect(response.statusText).toBe('Found')
    expect(response.headers.get('location')).toBe('/fr')
    expect(response.headers.get('x-redirect-by')).toBe('render:before')
    expect(response.headers.getSetCookie()).toEqual(['i18n_redirected=fr; Path=/'])
    expect(response.headers.get('content-type')).toBe('text/html')
    expect(await response.text()).toContain('url=/fr')
  })

  it('keeps a streamed page live through a replaced `render`', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => {
      const render = context.render
      context.render = async (event: unknown) => ({ ...await render(event), headers: { 'x-wrapped': '1' } })
    })
    const renderPage = () => {
      const streamed = new Response(new ReadableStream({ start (controller) { controller.enqueue(new TextEncoder().encode('<html>')) } }))
      markStreamedResponse(streamed)
      return Promise.resolve(streamed)
    }

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, renderPage, (body, init) => new Response(body, init))

    expect(response.headers.get('x-wrapped')).toBe('1')
    const { value } = await response.body!.getReader().read()
    expect(new TextDecoder().decode(value)).toBe('<html>')
  })

  it('fails the request when a replaced `render` returns no response', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => {
      context.render = () => Promise.resolve(undefined)
    })

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/page'), hooks, page(), (body, init) => new Response(body, init))

    expect(response.status).toBe(500)
    expect(await response.text()).toBe('No response returned from render handler: /page')
  })

  it('keeps the status of a response a listener sets without a body', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => {
      context.response = { headers: { location: '/fr' }, statusCode: 302 }
    })

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, page(), (body, init) => new Response(body, init))

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/fr')
    expect(await response.text()).toBe('')
  })

  function respondWith (response: Record<string, unknown>) {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => { context.response = response })
    return applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, page(), (body, init) => new Response(body, init))
  }

  it('keeps the status and headers of a redirect a listener sets with an empty body', async () => {
    const response = await respondWith({ headers: { location: '/fr' }, statusCode: 302, body: '' })

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/fr')
    expect(await response.text()).toBe('')
  })

  it('responds with no content to a `null` body a listener sets', async () => {
    const response = await respondWith({ body: null, headers: { 'content-length': '4' } })

    expect(response.status).toBe(204)
    expect(response.headers.has('content-length')).toBe(false)
    expect(response.body).toBeNull()
  })

  it('keeps the status a listener sets with a `null` body', async () => {
    const response = await respondWith({ body: null, statusCode: 404 })

    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  })

  it.each([[{ ok: true }], [[1, 2]]])('responds with JSON to an object or array body a listener sets (%j)', async (body) => {
    const response = await respondWith({ body })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toEqual(body)
  })

  it('responds with JSON to a `bigint` body a listener sets', async () => {
    const response = await respondWith({ body: 42n })

    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.text()).toBe('42')
  })

  it('keeps the content type a listener sets with an object body', async () => {
    const response = await respondWith({ body: { ok: true }, headers: { 'content-type': 'application/ld+json' } })

    expect(response.headers.get('content-type')).toBe('application/ld+json')
    expect(await response.text()).toBe('{"ok":true}')
  })

  it('responds with a `Response` a listener sets as the body, over the status and headers it sets', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => {
      context.event.res.headers.append('set-cookie', 'a=1')
      context.response = {
        statusCode: 201,
        statusMessage: 'From listener',
        headers: { 'x-listener': '1', 'x-shared': 'listener' },
        body: new Response('from response', { status: 203, headers: [['x-shared', 'response'], ['set-cookie', 'b=2']] }),
      }
    })

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, page(), (body, init) => new Response(body, init))

    expect(response.status).toBe(203)
    expect(response.statusText).toBe('From listener')
    expect(response.headers.get('x-listener')).toBe('1')
    expect(response.headers.get('x-shared')).toBe('response')
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(await response.text()).toBe('from response')
  })

  it.each([
    ['an http error', () => new HTTPError({ status: 418, statusText: 'Teapot' }), 418, false],
    ['an error with a v1 status code', () => Object.assign(new Error('gone'), { statusCode: 410 }), 410, false],
    ['a plain error', () => new Error('failed'), 500, true],
  ])('fails the request with %s a listener sets as the body', async (_, body, status, unhandled) => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    const event = mockEvent('http://nuxt/')
    hooks.hook('render:before', (context) => {
      context.response = { headers: { 'set-cookie': 'a=1' }, body: body() }
    })
    const renderPage = page()

    const error = await applyLegacyRenderBefore(event, hooks, renderPage, (body, init) => new Response(body, init)).catch(error => error)

    expect(renderPage).not.toHaveBeenCalled()
    expect(HTTPError.isError(error)).toBe(true)
    expect(error.status).toBe(status)
    expect(!!error.unhandled).toBe(unhandled)
    expect((event.context as any).nuxt['~response-headers'].getSetCookie()).toEqual(['a=1'])
  })

  it.each([
    ['a `Uint8Array`', () => new TextEncoder().encode('bytes')],
    ['a `Buffer`', () => Buffer.from('bytes')],
    ['a stream', () => new Blob(['bytes']).stream()],
  ])('sends %s body a listener sets as it is', async (_, body) => {
    const response = await respondWith({ body: body() })

    expect(response.headers.has('content-type')).toBe(false)
    expect(await response.text()).toBe('bytes')
  })

  it('renders with the function a listener puts in place of `render`', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    const event = mockEvent('http://nuxt/')
    const renderPage = vi.fn((_event: unknown) => Promise.resolve(new Response('<html>page</html>', {
      headers: [['content-type', 'text/html'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']],
    })))
    hooks.hook('render:before', (context) => {
      const render = context.render
      context.render = async (event: unknown) => {
        const rendered = await render(event)
        return { ...rendered, body: rendered.body.replace('page', 'wrapped'), headers: { ...rendered.headers, 'x-wrapped': '1' } }
      }
    })

    const response = await applyLegacyRenderBefore(event, hooks, renderPage, (body, init) => new Response(body, init))

    expect(renderPage).toHaveBeenCalledOnce()
    expect(response.headers.get('x-wrapped')).toBe('1')
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(await response.text()).toBe('<html>wrapped</html>')
  })

  it.each([
    ['with an empty response', (context: any) => { context.response = { body: '' } }],
    ['without a response', () => {}],
  ])('responds with the response a listener ends the request with (%s)', async (_, set) => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', async (context) => {
      await sendWebResponse(context.event, new Response('denied', { status: 403, headers: { 'content-type': 'text/plain' } }))
      set(context)
    })
    const renderPage = page()

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, renderPage, (body, init) => new Response(body, init))

    expect(renderPage).not.toHaveBeenCalled()
    expect([response.status, response.headers.get('content-type'), await response.text()]).toEqual([403, 'text/plain', 'denied'])
  })

  it.each([200, 401])('keeps the headers a listener sets before ending the request with a %i response', async (status) => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', async (context) => {
      context.event.res.headers.set('content-type', 'text/html')
      context.event.res.headers.set('www-authenticate', 'Bearer')
      context.event.res.headers.append('set-cookie', 'a=1')
      await sendWebResponse(context.event, Response.json({ ok: true }, { status, headers: { 'set-cookie': 'b=2' } }))
    })

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, page(), (body, init) => new Response(body, init))

    expect([response.status, response.headers.get('content-type'), response.headers.get('www-authenticate'), response.headers.getSetCookie(), await response.json()])
      .toEqual([status, 'application/json', 'Bearer', ['a=1', 'b=2'], { ok: true }])
  })

  it('responds with the body a listener sends with `send`', async () => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => {
      context.event.res.status = 401
      send(context.event, 'login required', 'text/plain')
    })

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, page(), (body, init) => new Response(body, init))

    expect([response.status, response.headers.get('content-type'), await response.text()]).toEqual([401, 'text/plain', 'login required'])
  })

  it.each([204, 304])('responds with no body to a %i page rendered through a replaced `render`', async (status) => {
    const hooks = createHooks<Record<string, (context: any) => void>>()
    hooks.hook('render:before', (context) => {
      const render = context.render
      context.render = async (event: unknown) => ({ ...await render(event), headers: { 'x-wrapped': '1' } })
    })
    const renderPage = () => Promise.resolve(new Response(null, { status, headers: { etag: '"page"' } }))

    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, renderPage, (body, init) => new Response(body, init))

    expect([response.status, response.headers.get('x-wrapped'), response.body]).toEqual([status, '1', null])
  })

  it.each([204, 304])('responds with no body to a %i a listener sets with a body', async (status) => {
    const response = await respondWith({ statusCode: status, body: 'stale' })

    expect([response.status, response.headers.get('content-type'), response.body]).toEqual([status, null, null])
  })
})

describe('nitro v2 plugin wrapper', () => {
  function runLegacyPlugin (plugin: (nitroApp: any) => void | Promise<void>) {
    const hooks = new HookableCore<Record<string, (...args: any[]) => any>>()
    observeLegacyHooks(hooks)
    const nitroApp = { hooks } as any
    const result = wrapLegacyPlugin(plugin, 'modules/runtime/plugin.ts')(nitroApp)
    return { hooks, nitroApp, result }
  }

  it('hands a v2 plugin a `callHook` that returns a promise, as Nitro v2 did', async () => {
    const listener = vi.fn()
    let called: unknown
    const { hooks } = runLegacyPlugin((nitroApp) => {
      nitroApp.hooks.hook('custom', listener)
      called = nitroApp.hooks.callHook('custom', 1)
    })

    expect(called).toBeInstanceOf(Promise)
    await called
    expect(listener).toHaveBeenCalledWith(1)
    expect(hooks.callHook('custom', 2)).toBeUndefined()
  })

  it('hands a v2 plugin `callHookWith`, calling the caller with a copy of the listeners and arguments as Hookable v5 did', () => {
    const configure = (params: { headers: Record<string, string> }) => { params.headers.token = 'abc' }
    const params = { headers: {} as Record<string, string> }
    let result: unknown
    let seenPrototype: number | undefined
    let hasMethods: boolean[] = []
    const { hooks } = runLegacyPlugin((nitroApp) => {
      hasMethods = [
        'callHookWith' in nitroApp.hooks,
        'callHookParallel' in nitroApp.hooks,
        'hookOnce' in nitroApp.hooks,
        'beforeEach' in nitroApp.hooks,
      ]
      nitroApp.hooks.hook('module:configure', configure)
      result = nitroApp.hooks.callHookWith((listeners: Array<typeof configure>, args: [typeof params]) => {
        listeners.forEach(listener => listener(...args))
        listeners.pop()
        return listeners.length
      }, 'module:configure', params)
      seenPrototype = nitroApp.hooks.callHookWith((listeners: unknown[]) => listeners.length, 'toString')
    })

    expect(hasMethods).toEqual([true, true, true, false])
    expect(result).toBe(0)
    expect(params.headers.token).toBe('abc')
    expect(seenPrototype).toBe(0)
    expect((hooks as any).callHookWith).toBeUndefined()
    expect((toLegacyApp({ hooks } as any).hooks as any).callHookWith((listeners: unknown[]) => listeners.length, 'module:configure')).toBe(1)
  })

  it('falls back to the observed listener registry when `_hooks` is absent', async () => {
    const registered = new Map<string, Array<(...args: any[]) => any>>()
    const hooks = {
      hook (name: string, fn: (...args: any[]) => any) {
        registered.set(name, [...registered.get(name) ?? [], fn])
        return () => { hooks.removeHook(name, fn) }
      },
      removeHook (name: string, fn: (...args: any[]) => any) {
        const list = registered.get(name)
        const index = list?.indexOf(fn) ?? -1
        if (index !== -1) {
          list!.splice(index, 1)
        }
      },
      callHook: () => {},
    }
    observeLegacyHooks(hooks)
    const legacyHooks = toLegacyApp({ hooks } as any).hooks as any
    const listener = vi.fn((value: number) => value * 3)
    const off = legacyHooks.hook('custom', listener)

    expect(legacyHooks.callHookWith((fns: Array<typeof listener>, args: [number]) => fns.map(fn => fn(...args)), 'custom', 4)).toEqual([12])
    await expect(legacyHooks.callHookParallel('custom', 5)).resolves.toEqual([15])
    off()
    await expect(legacyHooks.callHookParallel('custom', 5)).resolves.toEqual([])
  })

  it('hands a v2 plugin `callHookParallel`, resolving to what every listener returns and rejecting synchronous throws', async () => {
    let resolve!: () => void
    const started: number[] = []
    const { nitroApp } = runLegacyPlugin((app) => {
      app.hooks.hook('custom', async (value: number) => {
        started.push(1)
        await new Promise<void>((r) => { resolve = r })
        return value
      })
      app.hooks.hook('custom', (value: number) => {
        started.push(2)
        return value * 2
      })
    })
    const legacyHooks = toLegacyApp(nitroApp).hooks as any

    const result = legacyHooks.callHookParallel('custom', 2)
    expect(started).toEqual([1, 2])
    resolve()
    await expect(result).resolves.toEqual([2, 4])
    await expect(legacyHooks.callHookParallel('missing')).resolves.toEqual([])
    await expect(legacyHooks.callHookParallel('toString')).resolves.toEqual([])
    legacyHooks.hook('failing', () => Promise.reject(new Error('failed')))
    await expect(legacyHooks.callHookParallel('failing')).rejects.toThrow('failed')

    const syncStarted: number[] = []
    legacyHooks.hook('sync-throw', () => {
      syncStarted.push(1)
      throw new Error('sync boom')
    })
    legacyHooks.hook('sync-throw', () => {
      syncStarted.push(2)
      return 'ok'
    })
    const syncResult = legacyHooks.callHookParallel('sync-throw')
    expect(syncStarted).toEqual([1, 2])
    await expect(syncResult).rejects.toThrow('sync boom')
  })

  it('hands a v2 plugin `hookOnce`, removing the listener after one run, on unregister, and ignoring invalid input', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8010').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const listener = vi.fn()
    const cancelled = vi.fn()
    let unregister: (() => void) | undefined
    const { hooks } = runLegacyPlugin((nitroApp) => {
      nitroApp.hooks.hookOnce('beforeResponse', listener)
      nitroApp.hooks.hookOnce('beforeResponse', undefined as any)
      nitroApp.hooks.hookOnce('', listener)
      unregister = nitroApp.hooks.hookOnce('cancelled', cancelled)
    })

    expect(report).toHaveBeenCalledWith({ hook: 'beforeResponse' })
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(true)
    await hooks.callHook('beforeResponse', 1)
    await hooks.callHook('beforeResponse', 2)
    expect(listener.mock.calls).toEqual([[1]])
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(false)

    unregister!()
    unregister!()
    expect(hasLegacyHookListener(hooks, 'cancelled')).toBe(false)
    await hooks.callHook('cancelled', 1)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it('runs a `hookOnce` listener once even across overlapping async dispatches', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const onceListener = vi.fn()
    const { hooks } = runLegacyPlugin((nitroApp) => {
      nitroApp.hooks.hook('custom', () => gate)
      nitroApp.hooks.hookOnce('custom', onceListener)
    })

    const first = hooks.callHook('custom', 1)
    const second = hooks.callHook('custom', 2)
    release()
    await Promise.all([first, second])
    await hooks.callHook('custom', 3)

    expect(onceListener.mock.calls).toEqual([[1]])
  })

  it('reports a `close` listener registered with `hookOnce` while prerendering', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8017').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      vi.unstubAllGlobals()
      report.mockRestore()
    })
    const listener = vi.fn()
    const { hooks } = runLegacyPlugin((app) => {
      app.hooks.hookOnce('close', listener)
    })

    expect(report).toHaveBeenCalledWith({ plugin: 'modules/runtime/plugin.ts' })
    await hooks.callHook('close')
    await hooks.callHook('close')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('provides Hookable v5 signatures even on Hookable v6 instances and preserves plugin overrides', async () => {
    const hooks = createHooks<Record<string, (...args: any[]) => any>>()
    const received: unknown[] = []
    hooks.hook('custom', (a: number, b: number) => {
      received.push([a, b])
      return a + b
    })
    const legacyHooks = toLegacyApp({ hooks } as any).hooks as any

    const sum = legacyHooks.callHookWith(
      (fns: Array<(a: number, b: number) => number>, args: [number, number]) => fns.map(fn => fn(...args)),
      'custom',
      2,
      3,
    )
    expect(sum).toEqual([5])
    expect(received).toEqual([[2, 3]])
    await expect(legacyHooks.callHookParallel('missing')).resolves.toEqual([])
    expect(hooks.callHookParallel('missing')).toBeUndefined()

    const decorated = vi.fn()
    const original = legacyHooks.callHookWith
    legacyHooks.callHookWith = (...args: any[]) => {
      decorated(args[1])
      return original(...args)
    }
    expect(legacyHooks.callHookWith((fns: unknown[]) => fns.length, 'custom')).toBe(1)
    expect(decorated).toHaveBeenCalledWith('custom')

    // Hookable v6 dispatches through its own `callHookWith`, with a different signature
    received.length = 0
    decorated.mockClear()
    await hooks.callHook('custom', 2, 3)
    expect(received).toEqual([[2, 3]])
    expect(decorated).not.toHaveBeenCalled()
  })

  it.each([
    ['HookableCore', () => new HookableCore()],
    ['Hookable', () => createHooks()],
  ])('keeps a Hookable v5 method the app installed on a `%s` instance', (_, create) => {
    const hooks = create() as any
    const callHookWith = vi.fn(() => 'app')
    hooks.callHookWith = callHookWith
    const legacyHooks = toLegacyApp({ hooks } as any).hooks as any

    expect(legacyHooks.callHookWith(() => 'shim', 'custom', 1)).toBe('app')
    expect(callHookWith).toHaveBeenCalledWith(expect.any(Function), 'custom', 1)
  })

  it.each([
    ['HookableCore', () => new HookableCore<Record<string, (...args: any[]) => any>>()],
    ['hooks without `_hooks`', () => {
      const registered = new Map<string, Array<(...args: any[]) => any>>()
      const facade = {
        hook (name: string, fn: (...args: any[]) => any) {
          registered.set(name, [...registered.get(name) ?? [], fn])
          return () => { facade.removeHook(name, fn) }
        },
        removeHook (name: string, fn: (...args: any[]) => any) {
          const list = registered.get(name)
          const index = list?.indexOf(fn) ?? -1
          if (index !== -1) {
            list!.splice(index, 1)
          }
        },
        callHook: async (name: string, ...args: any[]) => {
          for (const fn of [...registered.get(name) ?? []]) {
            await fn(...args)
          }
        },
      }
      return facade
    }],
  ])('preserves response rollback and once-only listeners when dispatching via v5 `callHookWith` (%s)', async (_, create) => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8008').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })

    const hooks = create() as any
    const nitroApp = { hooks }
    plugin(nitroApp as any)

    const onceSeen: unknown[] = []
    wrapLegacyPlugin((app: any) => {
      const original = app.hooks.callHook
      app.hooks.callHook = (name: string, ...args: any[]) => {
        if (name === 'beforeResponse') {
          return app.hooks.callHookWith(async (fns: Array<(...a: any[]) => any>, hookArgs: any[]) => {
            for (const fn of fns) {
              await fn(...hookArgs)
            }
          }, name, ...args)
        }
        return original(name, ...args)
      }

      app.hooks.hook('beforeResponse', (event: any) => {
        event.res.headers.set('x-valid', '1')
      })
      app.hooks.hook('beforeResponse', (event: any, response: any) => {
        event.res.headers.set('x-rolled-back', '1')
        response.body = 'replaced'
      })
      app.hooks.hookOnce('beforeResponse', (event: any, response: any) => {
        onceSeen.push(response.body)
        event.res.headers.set('x-once', '1')
      })
    }, 'modules/runtime/plugin.ts')(nitroApp as any)

    const res1 = new Response('original', { headers: { 'content-type': 'text/html', 'content-length': '8' } })
    await hooks.callHook('response', res1, { res: { headers: new Headers() } })
    expect(await res1.text()).toBe('original')
    expect(res1.headers.get('x-valid')).toBe('1')
    expect(res1.headers.get('x-rolled-back')).toBe(null)
    expect(res1.headers.get('x-once')).toBe('1')
    expect(onceSeen).toEqual(['original'])
    expect(report).toHaveBeenCalledWith({ hook: 'beforeResponse' })

    const res2 = new Response('second', { headers: { 'content-type': 'text/html', 'content-length': '6' } })
    await hooks.callHook('response', res2, { res: { headers: new Headers() } })
    expect(await res2.text()).toBe('second')
    expect(res2.headers.get('x-valid')).toBe('1')
    expect(res2.headers.get('x-rolled-back')).toBe(null)
    expect(res2.headers.get('x-once')).toBe(null)
    expect(onceSeen).toEqual(['original'])
  })

  it('reaches the listeners through a `callHook` a v2 plugin decorates', async () => {
    const listener = vi.fn()
    const decorator = vi.fn()
    let decorated: ((...args: any[]) => Promise<unknown>) | undefined
    const { hooks } = runLegacyPlugin((nitroApp) => {
      nitroApp.hooks.hook('custom', listener)
      const original = nitroApp.hooks.callHook.bind(nitroApp.hooks)
      nitroApp.hooks.callHook = (...args: any[]) => {
        decorator(...args)
        return original(...args)
      }
      decorated = nitroApp.hooks.callHook
    })

    await decorated!('custom', 1)
    await hooks.callHook('custom', 2)

    expect(decorator.mock.calls).toEqual([['custom', 1], ['custom', 2]])
    expect(listener.mock.calls).toEqual([[1], [2]])
  })

  it('registers and removes listeners on the hooks Nitro runs', async () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8010').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    const listener = vi.fn()
    let off: (() => void) | undefined
    const { hooks } = runLegacyPlugin((nitroApp) => {
      off = nitroApp.hooks.hook('beforeResponse', listener)
    })

    expect(report).toHaveBeenCalledWith({ hook: 'beforeResponse' })
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(true)
    await hooks.callHook('beforeResponse')
    expect(listener).toHaveBeenCalledTimes(1)

    off!()
    expect(hasLegacyHookListener(hooks, 'beforeResponse')).toBe(false)
  })

  it('runs a `render:before` listener a v2 plugin registers', async () => {
    const { hooks } = runLegacyPlugin((nitroApp) => {
      nitroApp.hooks.hook('render:before', (context: any) => {
        context.response = { body: '<html>from plugin</html>', statusCode: 202 }
      })
    })

    expect(hasLegacyHookListener(hooks, 'render:before')).toBe(true)
    const response = await applyLegacyRenderBefore(mockEvent('http://nuxt/'), hooks, () => Promise.resolve(new Response('page')), (body, init) => new Response(body, init))
    expect(response.status).toBe(202)
    expect(await response.text()).toBe('<html>from plugin</html>')
  })

  it('writes to the app Nitro runs and keeps the result of an async plugin', () => {
    const ready = Promise.resolve()
    const { nitroApp, result } = runLegacyPlugin((app) => {
      app.custom = true
      return ready
    })

    expect(nitroApp.custom).toBe(true)
    expect(result).toBe(ready)
  })

  it('reports once per plugin a `close` listener registered while prerendering, and still registers it', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8017').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      vi.unstubAllGlobals()
      report.mockRestore()
    })
    const listener = vi.fn()
    const { hooks, nitroApp } = runLegacyPlugin((app) => {
      app.hooks.hook('close', listener)
      app.hooks.hook('close', listener)
      app.hooks.hook('render:html', () => {})
    })
    wrapLegacyPlugin((app) => {
      app.hooks.hook('close', listener)
    }, 'server/plugins/other.ts')(nitroApp)

    expect(report.mock.calls).toEqual([[{ plugin: 'modules/runtime/plugin.ts' }], [{ plugin: 'server/plugins/other.ts' }]])
    await hooks.callHook('close')
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('registers listeners while prerendering after a plugin replaces `hook` with one calling the previous `hook`', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8017').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      vi.unstubAllGlobals()
      report.mockRestore()
    })
    const listener = vi.fn()
    const registered: string[] = []
    const { hooks } = runLegacyPlugin((app) => {
      const hook = app.hooks.hook
      app.hooks.hook = (name: string, fn: any) => {
        registered.push(name)
        return hook(name, fn)
      }
      app.hooks.hook('render:html', listener)
      app.hooks.hook('close', listener)
    })

    expect(registered).toEqual(['render:html', 'close'])
    expect(report).toHaveBeenCalledOnce()
    await hooks.callHook('render:html')
    await hooks.callHook('close')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('reports a `close` listener an async plugin registers while prerendering, but not one registered after its setup', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8017').mockImplementation(() => ({}) as any)
    onTestFinished(() => {
      vi.unstubAllGlobals()
      report.mockRestore()
    })
    let app: any
    const { nitroApp, result } = runLegacyPlugin(async (legacyApp) => {
      await Promise.resolve()
      legacyApp.hooks.hook('close', () => {})
    })
    await result
    await wrapLegacyPlugin(async (legacyApp) => {
      app = legacyApp
      await Promise.resolve()
    }, 'server/plugins/other.ts')(nitroApp)
    app.hooks.hook('close', () => {})

    expect(report.mock.calls).toEqual([[{ plugin: 'modules/runtime/plugin.ts' }]])
  })

  it('does not report a `close` listener outside the prerenderer', () => {
    const report = vi.spyOn(nitroCompatServerDiagnostics, 'NUXT_E8017').mockImplementation(() => ({}) as any)
    onTestFinished(() => { report.mockRestore() })
    runLegacyPlugin((nitroApp) => {
      nitroApp.hooks.hook('close', () => {})
    })

    expect(report).not.toHaveBeenCalled()
  })
})
