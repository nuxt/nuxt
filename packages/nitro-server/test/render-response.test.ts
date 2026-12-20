import { IncomingMessage, ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Socket } from 'node:net'
import { inspect } from 'node:util'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createHooks as createHookable } from 'hookable'
import { mockEvent } from 'nitro/h3'
import { FastResponse } from 'srvx'

import { getEndedResponse, isResponseEnded } from '../../nitro-compat/src/runtime/ended-response.ts'
import { prepareLegacyEvent } from '../../nitro-compat/src/runtime/event.ts'
import type { LegacyH3Event } from '../../nitro-compat/src/runtime/h3-v1.ts'
import { send, sendError, sendNoContent, sendRedirect, sendStream, sendWebResponse } from '../../nitro-compat/src/runtime/h3-v1-app.ts'
import { hasLegacyHookListener, observeLegacyHooks } from '../../nitro-compat/src/runtime/hook-registry.ts'
import { applyLegacyRenderResponse, applyLegacyRenderResponseTo, isStreamedResponse, markStreamedResponse, rememberRenderBody } from '../../nitro-compat/src/runtime/render-response.ts'
import { toRenderBody } from '../src/runtime/utils/renderer/render-body.ts'

function createHooks (handler?: (response: any, context: any) => void) {
  return {
    _hooks: handler ? { 'render:response': [handler] } : {},
    callHook: (_name: string, ...args: any[]) => handler?.(args[0], args[1]),
  }
}

describe('legacy `render:response` hook', () => {
  it('keeps the encoded body when nothing replaces it', async () => {
    const event = mockEvent('http://nuxt/')
    expect(await applyLegacyRenderResponse(event, createHooks(), toRenderBody('<html></html>'))).toBeUndefined()
  })

  it('exposes the rendered html to the listener', async () => {
    const event = mockEvent('http://nuxt/')
    let seen: string | undefined
    await applyLegacyRenderResponse(event, createHooks((response) => { seen = response.body }), toRenderBody(['<html>', '</html>']))
    expect(seen).toBe('<html></html>')
  })

  it('applies headers set on the event and on the payload', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')

    await applyLegacyRenderResponse(event, createHooks((response, { event }) => {
      event.res.headers.set('content-security-policy', `script-src 'nonce-abc'`)
      response.headers['x-from-payload'] = 'yes'
    }), toRenderBody('<html></html>'))

    expect(event.res.headers.get('content-security-policy')).toBe(`script-src 'nonce-abc'`)
    expect(event.res.headers.get('x-from-payload')).toBe('yes')
    expect(event.res.headers.get('content-type')).toBe('text/html')
  })

  it('deletes a header removed from the payload', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('x-powered-by', 'Nuxt')

    await applyLegacyRenderResponse(event, createHooks((response) => {
      delete response.headers['x-powered-by']
    }), toRenderBody('<html></html>'))

    expect(event.res.headers.has('x-powered-by')).toBe(false)
  })

  it('keeps a header removed from the event', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('x-frame-options', 'DENY')

    await applyLegacyRenderResponse(event, createHooks((_response, { event }) => {
      event.res.headers.delete('x-frame-options')
    }), toRenderBody('<html></html>'))

    expect(event.res.headers.has('x-frame-options')).toBe(false)
  })

  it('reads headers set on the event after the hook was called', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('x-frame-options', 'DENY')

    await applyLegacyRenderResponse(event, createHooks((response, { event }) => {
      event.res.headers.set('x-frame-options', 'SAMEORIGIN')
      event.res.headers.set('x-added', 'yes')
      for (const [name, value] of Object.entries<string>(response.headers)) {
        event.res.headers.set(name, value)
      }
      expect(response.headers['X-Added']).toBe('yes')
    }), toRenderBody('<html></html>'))

    expect(event.res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
  })

  it('leaves `set-cookie` out of the payload headers', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')
    event.res.headers.append('set-cookie', 'a=1')
    event.res.headers.append('set-cookie', 'b=2')

    await applyLegacyRenderResponse(event, createHooks((response, { event }) => {
      expect({ ...response.headers }).toEqual({ 'content-type': 'text/html' })
      for (const [name, value] of Object.entries<string>(response.headers)) {
        event.res.headers.set(name, value)
      }
    }), toRenderBody('<html></html>'))

    expect(event.res.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
  })

  it('shows the payload headers when inspected', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')
    event.res.headers.set('set-cookie', 'a=1')

    let inspected: string | undefined
    await applyLegacyRenderResponse(event, createHooks((response) => {
      response.headers['x-render-response'] = 'yes'
      delete response.headers['content-type']
      inspected = inspect(response.headers)
    }), toRenderBody('<html></html>'))

    expect(inspected).toContain(`{ 'x-render-response': 'yes' }`)
  })

  it('applies headers from a replaced payload record', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')

    await applyLegacyRenderResponse(event, createHooks((response) => {
      response.headers = { 'x-replaced': 'yes' }
    }), toRenderBody('<html></html>'))

    expect(event.res.headers.get('x-replaced')).toBe('yes')
    expect(event.res.headers.get('content-type')).toBe('text/html')
  })

  it('applies a status and body replacement', async () => {
    const event = mockEvent('http://nuxt/')

    const body = await applyLegacyRenderResponse(event, createHooks((response) => {
      response.statusCode = 503
      response.statusMessage = 'Unavailable'
      response.body = '<html>replaced</html>'
    }), toRenderBody('<html></html>'))

    expect(body).toBe('<html>replaced</html>')
    expect(event.res.status).toBe(503)
    expect(event.res.statusText).toBe('Unavailable')
  })

  it('offers each listener the body set by the previous one', async () => {
    const event = mockEvent('http://nuxt/')
    const hooks = {
      callHook (_name: string, response: { body: string }) {
        response.body = response.body.replace('</html>', '<!--first--></html>')
        response.body = response.body.replace('</html>', '<!--second--></html>')
      },
    }

    expect(await applyLegacyRenderResponse(event, hooks, toRenderBody('<html></html>'))).toBe('<html><!--first--><!--second--></html>')
  })

  it('drops header and status writes when a body replacement is ignored on a streamed response', async () => {
    const event = mockEvent('http://nuxt/')
    event.res.status = 200
    event.res.statusText = 'OK'
    event.res.headers.set('content-type', 'text/html')
    event.res.headers.append('set-cookie', 'keep=1')

    const body = await applyLegacyRenderResponse(event, createHooks((response, { event }) => {
      response.body = '<html>replaced</html>'
      response.headers['content-encoding'] = 'br'
      response.headers['x-streamed'] = 'yes'
      delete response.headers['content-type']
      event.res.headers.append('set-cookie', 'dropped=1')
      response.statusCode = 503
      response.statusMessage = 'Unavailable'
    }), undefined)

    expect(body).toBeUndefined()
    expect(event.res.headers.get('content-encoding')).toBe(null)
    expect(event.res.headers.get('x-streamed')).toBe(null)
    expect(event.res.headers.get('content-type')).toBe('text/html')
    expect(event.res.headers.getSetCookie()).toEqual(['keep=1'])
    expect(event.res.status).toBe(200)
    expect(event.res.statusText).toBe('OK')
  })

  it('drops header, status, and Node response writes when a listener replaces the body with a non-string value', async () => {
    let serverError: unknown
    const server = createServer((req, res) => {
      void (async () => {
        res.setHeader('x-node-only', 'keep')
        const request = new Request(`http://127.0.0.1${req.url}`)
        Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
        const event = prepareLegacyEvent(mockEvent(request)) as LegacyH3Event
        event.res.status = 200
        event.res.headers.set('content-type', 'text/html')
        event.res.headers.append('set-cookie', 'a=1')

        const body = await applyLegacyRenderResponse(event, createHooks((response, { event }) => {
          response.body = Buffer.from('compressed') as unknown as string
          response.headers = { 'content-encoding': 'br', 'x-replaced': 'yes' }
          event.res.headers.delete('content-type')
          event.res.headers.append('set-cookie', 'dropped=1')
          event.node.res.setHeader('content-encoding', 'br')
          event.node.res.removeHeader('x-node-only')
          response.statusCode = 206
        }), toRenderBody('<html>original</html>'))

        expect(body).toBeUndefined()
        const rawHeaders: string[] = []
        for (const [key, value] of event.res.headers) {
          rawHeaders.push(key, value)
        }
        res.writeHead(event.res.status ?? 200, rawHeaders)
        res.end('<html>original</html>')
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
    expect(clientRes.status).toBe(200)
    expect(clientRes.headers.get('content-type')).toBe('text/html')
    expect(clientRes.headers.get('content-encoding')).toBe(null)
    expect(clientRes.headers.get('x-replaced')).toBe(null)
    expect(clientRes.headers.get('x-node-only')).toBe('keep')
    expect(clientRes.headers.getSetCookie()).toEqual(['a=1'])
  })

  it('isolates dropped `render:response` body replacements per listener while keeping valid listeners intact', async () => {
    // buffered: valid string replacement -> dropped non-string replacement -> valid header writer
    {
      const hooks = createHookable()
      // pre-registered before observeLegacyHooks
      hooks.hook('render:response', (response: any) => {
        response.body = '<html>first</html>'
        response.headers['x-first'] = '1'
      })
      observeLegacyHooks(hooks)
      expect(hasLegacyHookListener(hooks, 'render:response')).toBe(true)

      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = new Uint8Array([1, 2, 3])
        response.headers['content-encoding'] = 'br'
        delete response.headers['x-first']
        event.res.headers.append('set-cookie', 'dropped=1')
        response.statusCode = 500
      })

      let thirdSeenBody: unknown
      hooks.hook('render:response', (response: any) => {
        thirdSeenBody = response.body
        response.headers['x-third'] = '1'
      })

      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))

      expect(replaced).toBe('<html>first</html>')
      expect(thirdSeenBody).toBe('<html>first</html>')
      expect(event.res.status).toBe(200)
      expect(event.res.headers.get('x-first')).toBe('1')
      expect(event.res.headers.get('x-third')).toBe('1')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.getSetCookie()).toEqual([])
    }

    // streamed: valid header listener -> dropped body replacer -> valid header listener
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.headers['content-security-policy'] = `script-src 'nonce-abc'`
      })
      hooks.hook('render:response', (response: any) => {
        response.body = '<html>replaced</html>'
        response.headers['content-encoding'] = 'br'
        delete response.headers['content-security-policy']
      })
      hooks.hook('render:response', (response: any) => {
        response.headers['x-after'] = '1'
      })

      const event = mockEvent('http://nuxt/')
      const replaced = await applyLegacyRenderResponse(event, hooks, undefined)

      expect(replaced).toBeUndefined()
      expect(event.res.headers.get('content-security-policy')).toBe(`script-src 'nonce-abc'`)
      expect(event.res.headers.get('x-after')).toBe('1')
      expect(event.res.headers.get('content-encoding')).toBe(null)
    }

    // throwing after a dropped body replacement still rolls back headers
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.headers['content-encoding'] = 'br'
        response.body = Buffer.from('compressed')
        throw new Error('render-boom')
      })

      const event = mockEvent('http://nuxt/')
      event.res.headers.set('content-type', 'text/html')
      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('render-boom')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('content-type')).toBe('text/html')
    }
  })

  it('rolls back headers when `beforeEach` or `afterEach` drops a `render:response` body replacement', async () => {
    const hooks = createHookable()
    observeLegacyHooks(hooks)
    hooks.beforeEach((ctx) => {
      if (ctx.name === 'render:response') {
        const response = ctx.args[0] as any
        response.headers['content-encoding'] = 'br'
        response.body = Buffer.from('bad-before')
      }
    })
    hooks.afterEach((ctx) => {
      if (ctx.name === 'render:response') {
        const response = ctx.args[0] as any
        delete response.headers['x-valid']
        response.headers['x-after-bad'] = '1'
        response.body = Buffer.from('bad-after')
      }
    })
    hooks.hook('render:response', (response: any) => {
      expect(response.headers['content-encoding']).toBeUndefined()
      response.headers['x-valid'] = '1'
    })

    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')
    const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))

    expect(replaced).toBeUndefined()
    expect(event.res.headers.get('content-encoding')).toBe(null)
    expect(event.res.headers.get('x-after-bad')).toBe(null)
    expect(event.res.headers.get('x-valid')).toBe('1')
  })

  it('keeps an invalid `render:response` body write sticky across opaque outer callbacks and isolates observed `beforeEach` callbacks', async () => {
    // two observed `beforeEach` callbacks are isolated: #1 drops Buffer + br, #2 commits plain string cleanly
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.beforeEach((ctx) => {
        if (ctx.name === 'render:response') {
          const response = ctx.args[0] as any
          response.body = Buffer.from('compressed')
          response.headers['content-encoding'] = 'br'
        }
      })
      hooks.beforeEach((ctx) => {
        if (ctx.name === 'render:response') {
          const response = ctx.args[0] as any
          response.body = '<html>plain</html>'
        }
      })
      hooks.hook('render:response', (response: any) => {
        expect(response.body).toBe('<html>plain</html>')
        expect(response.headers['content-encoding']).toBeUndefined()
        response.headers['x-valid'] = '1'
      })

      const event = mockEvent('http://nuxt/')
      event.res.headers.set('content-type', 'text/html')
      const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))

      expect(replaced).toBe('<html>plain</html>')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('x-valid')).toBe('1')
    }

    // two unobserved listeners sharing the outer payload
    {
      const hooks = {
        callHook (_name: string, response: any) {
          response.body = Buffer.from('compressed')
          response.headers['content-encoding'] = 'br'
          response.body = '<html>plain</html>'
        },
      }
      const event = mockEvent('http://nuxt/')
      event.res.headers.set('content-type', 'text/html')
      const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))

      expect(replaced).toBeUndefined()
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('content-type')).toBe('text/html')
    }
  })

  it('restores headers from before a pending string body replacement when `render:response` dispatch throws', async () => {
    // same listener replaces body with a string, sets content-encoding, then throws
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.headers['content-encoding'] = 'br'
        response.body = '<html>compressed</html>'
        response.statusCode = 206
        throw new Error('same-listener-boom')
      })

      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('same-listener-boom')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('content-type')).toBe('text/html')
      expect(event.res.status).toBe(200)
    }

    // earlier listener commits valid string replacement + br, later listener throws
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.headers['x-before-replace'] = 'keep'
      })
      hooks.hook('render:response', (response: any) => {
        response.body = '<html>compressed</html>'
        response.headers['content-encoding'] = 'br'
        delete response.headers['x-before-replace']
        response.statusCode = 206
      })
      hooks.hook('render:response', () => {
        throw new Error('later-listener-boom')
      })

      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('later-listener-boom')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('x-before-replace')).toBe('keep')
      expect(event.res.status).toBe(200)
    }

    // throwing without any pending body replacement preserves headers for error propagation
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        event.res.headers.append('set-cookie', 'session=1')
        response.headers['www-authenticate'] = 'Bearer'
        throw new Error('auth-failed')
      })

      const event = mockEvent('http://nuxt/')
      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('auth-failed')
      expect(event.res.headers.get('www-authenticate')).toBe('Bearer')
      expect(event.res.headers.getSetCookie()).toEqual(['session=1'])
    }

    // unobserved listener replaces body with a string, sets br, then throws
    {
      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      await expect(applyLegacyRenderResponse(event, createHooks((response) => {
        response.headers['content-encoding'] = 'br'
        response.body = '<html>compressed</html>'
        response.statusCode = 206
        throw new Error('unobserved-boom')
      }), toRenderBody('<html>original</html>'))).rejects.toThrow('unobserved-boom')

      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('content-type')).toBe('text/html')
      expect(event.res.status).toBe(200)
    }

    // buffered listener commits string replacement + br, then `afterEach` reassigns headers with an invalid name
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.body = '<html>compressed</html>'
        response.headers['content-encoding'] = 'br'
      })
      hooks.afterEach((ctx) => {
        if (ctx.name === 'render:response') {
          const response = ctx.args[0] as any
          response.headers = { 'bad header': '1' }
        }
      })

      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow(TypeError)
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('content-type')).toBe('text/html')
      expect(event.res.status).toBe(200)
    }

    // unobserved listener replaces body with string and reassigns headers with a valid header followed by an invalid name
    {
      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      await expect(applyLegacyRenderResponse(event, createHooks((response) => {
        response.body = '<html>compressed</html>'
        response.headers = { 'content-encoding': 'br', 'bad header': '1' }
      }), toRenderBody('<html>original</html>'))).rejects.toThrow(TypeError)

      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('content-type')).toBe('text/html')
      expect(event.res.status).toBe(200)
    }
  })

  it('rolls back headers and clears ended state when a `render:response` listener uses v1 send helpers or `event.node.res.end()`', async () => {
    const cases: Array<[string, (event: any) => void]> = [
      ['send', (event) => {
        event.res.headers.set('content-encoding', 'br')
        send(event, 'compressed', 'text/plain')
      }],
      ['sendStream', (event) => {
        event.res.headers.set('content-encoding', 'br')
        sendStream(event, new Blob(['compressed']).stream())
      }],
      ['sendWebResponse', (event) => {
        event.res.headers.set('content-encoding', 'br')
        sendWebResponse(event, new Response('compressed'))
      }],
      ['sendRedirect', (event) => {
        sendRedirect(event, '/moved', 302)
      }],
      ['sendNoContent', (event) => {
        event.res.headers.set('content-encoding', 'br')
        sendNoContent(event, 204)
      }],
      ['sendError', (event) => {
        sendError(event, Object.assign(new Error('nope'), { statusCode: 400 }))
      }],
      ['event.node.res.end', (event) => {
        event.node.res.setHeader('content-encoding', 'br')
        event.node.res.end('compressed')
      }],
    ]

    for (const [label, endWith] of cases) {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.headers['x-valid-before'] = '1'
      })
      hooks.hook('render:response', (response: any, { event }: any) => {
        delete response.headers['x-valid-before']
        endWith(event)
      })
      hooks.hook('render:response', (response: any, { event }: any) => {
        expect(getEndedResponse(event)).toBeUndefined()
        expect(isResponseEnded(event)).toBe(false)
        response.headers['x-valid-after'] = '1'
      })

      const event = prepareLegacyEvent(mockEvent('http://nuxt/')) as LegacyH3Event
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')
      const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))

      expect(replaced, label).toBeUndefined()
      expect(event.res.headers.get('content-encoding'), label).toBe(null)
      expect(event.res.headers.get('content-type'), label).toBe('text/html')
      expect(event.res.headers.get('location'), label).toBe(null)
      expect(event.res.headers.get('x-valid-before'), label).toBe('1')
      expect(event.res.headers.get('x-valid-after'), label).toBe('1')
      expect(event.res.status, label).toBe(200)
      expect(getEndedResponse(event), label).toBeUndefined()
      expect(isResponseEnded(event), label).toBe(false)
    }
  })

  it('does not treat a no-op `response.body` string assignment as a pending replacement', async () => {
    const hooks = createHookable()
    observeLegacyHooks(hooks)
    hooks.hook('render:response', (response: any) => {
      response.body = response.body.replace('not-present', 'other')
      response.headers['x-noop-listener'] = '1'
    })
    hooks.hook('render:response', (response: any, { event }: any) => {
      response.headers['www-authenticate'] = 'Bearer'
      event.res.headers.append('set-cookie', 'session=1')
      throw new Error('auth-failed')
    })

    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')
    await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('auth-failed')
    expect(event.res.headers.get('x-noop-listener')).toBe('1')
    expect(event.res.headers.get('www-authenticate')).toBe('Bearer')
    expect(event.res.headers.getSetCookie()).toEqual(['session=1'])
  })

  it('preserves independent error headers from a later throwing listener while reverting an earlier pending body replacement', async () => {
    const hooks = createHookable()
    observeLegacyHooks(hooks)
    hooks.hook('render:response', (response: any, { event }: any) => {
      response.body = '<html>compressed</html>'
      response.headers['content-encoding'] = 'br'
      delete response.headers['x-initial']
      event.res.headers.append('set-cookie', 'from-replacer=1')
      response.statusCode = 206
    })
    hooks.hook('render:response', (response: any, { event }: any) => {
      response.headers['www-authenticate'] = 'Bearer'
      event.res.headers.append('set-cookie', 'session=1')
      throw new Error('later-auth-failed')
    })

    const event = mockEvent('http://nuxt/')
    event.res.status = 200
    event.res.headers.set('content-type', 'text/html')
    event.res.headers.set('x-initial', 'keep')
    event.res.headers.append('set-cookie', 'initial=1')

    await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('later-auth-failed')
    expect(event.res.headers.get('content-encoding')).toBe(null)
    expect(event.res.headers.get('x-initial')).toBe('keep')
    expect(event.res.headers.get('www-authenticate')).toBe('Bearer')
    expect(event.res.headers.getSetCookie()).toEqual(['initial=1', 'session=1'])
    expect(event.res.status).toBe(200)
  })

  it('isolates multiple `beforeEach` callbacks on `render:response` so a dropped write preserves earlier callback headers', async () => {
    const hooks = createHookable()
    observeLegacyHooks(hooks)
    hooks.beforeEach((ctx) => {
      if (ctx.name === 'render:response') {
        const response = ctx.args[0] as any
        response.headers['x-before-keep'] = '1'
      }
    })
    hooks.beforeEach((ctx) => {
      if (ctx.name === 'render:response') {
        const response = ctx.args[0] as any
        delete response.headers['x-before-keep']
        response.headers['content-encoding'] = 'br'
        response.body = Buffer.from('compressed')
      }
    })
    hooks.hook('render:response', (response: any) => {
      expect(response.headers['x-before-keep']).toBe('1')
      expect(response.headers['content-encoding']).toBeUndefined()
      response.headers['x-listener'] = '1'
    })

    const event = mockEvent('http://nuxt/')
    event.res.headers.set('content-type', 'text/html')
    const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))

    expect(replaced).toBeUndefined()
    expect(event.res.headers.get('x-before-keep')).toBe('1')
    expect(event.res.headers.get('x-listener')).toBe('1')
    expect(event.res.headers.get('content-encoding')).toBe(null)
  })

  it('replays later `delete(set-cookie)` and `append()` operations on the pre-replacement baseline without resurrecting old cookies or leaking pending values', async () => {
    // delete('set-cookie') after pending replacement must NOT resurrect sid=old
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = '<html>compressed</html>'
        response.headers['content-encoding'] = 'br'
        event.res.headers.delete('set-cookie')
        event.res.headers.append('set-cookie', 'sid=pending')
      })
      hooks.hook('render:response', (_response: any, { event }: any) => {
        event.res.headers.delete('set-cookie')
        throw new Error('clear-cookies-and-fail')
      })

      const event = mockEvent('http://nuxt/')
      event.res.headers.set('content-type', 'text/html')
      event.res.headers.append('set-cookie', 'sid=old')

      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('clear-cookies-and-fail')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.getSetCookie()).toEqual([])
    }

    // append() on a header touched by a pending replacement must NOT leak the pending value
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = '<html>compressed</html>'
        event.res.headers.set('x-list', 'pending')
        event.res.headers.append('x-trace', 'pending')
      })
      hooks.hook('render:response', (_response: any, { event }: any) => {
        event.res.headers.append('x-list', 'later')
        event.res.headers.append('x-trace', 'later')
        throw new Error('append-and-fail')
      })

      const event = mockEvent('http://nuxt/')
      event.res.headers.set('x-trace', 'base')

      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('append-and-fail')
      expect(event.res.headers.get('x-list')).toBe('later')
      expect(event.res.headers.get('x-trace')).toBe('base, later')
      expect(Object.hasOwn(event.res.headers, 'set')).toBe(false)
      expect(Object.hasOwn(event.res.headers, 'append')).toBe(false)
      expect(Object.hasOwn(event.res.headers, 'delete')).toBe(false)
    }

    // reassigned `response.headers = { ...response.headers, ... }` does not re-inject pending headers on throw,
    // and Node `ServerResponse` `appendHeader`/`removeHeader` replay cleanly on the pre-replacement baseline
    {
      const req = new IncomingMessage(new Socket())
      const res = new ServerResponse(req)
      res.setHeader('set-cookie', ['sid=old'])
      res.setHeader('x-trace', 'base')
      const request = new Request('http://nuxt/')
      Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
      const event = prepareLegacyEvent(mockEvent(request)) as LegacyH3Event
      event.res.headers.set('content-type', 'text/html')
      event.res.headers.set('x-trace', 'base')
      event.res.headers.append('set-cookie', 'sid=old')

      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = '<html>compressed</html>'
        event.node.res.setHeader('content-encoding', 'br')
        event.node.res.setHeader('set-cookie', ['sid=pending'])
        event.node.res.appendHeader('x-trace', 'pending')
      })
      hooks.hook('render:response', (response: any) => {
        response.headers = { ...response.headers, 'x-keep': '1' }
      })
      hooks.hook('render:response', (_response: any, { event }: any) => {
        event.node.res.removeHeader('set-cookie')
        event.node.res.appendHeader('x-trace', 'later')
        throw new Error('node-replay-fail')
      })

      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('node-replay-fail')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.get('x-keep')).toBe('1')
      expect(event.res.headers.get('x-trace')).toBe('base, later')
      expect(event.res.headers.getSetCookie()).toEqual([])
      expect(res.getHeader('content-encoding')).toBeUndefined()
      expect(res.getHeader('set-cookie')).toBeUndefined()
      expect(res.getHeader('x-trace')).toEqual(['base', 'later'])
      expect(Object.hasOwn(res, 'setHeader')).toBe(false)
      expect(Object.hasOwn(res, 'appendHeader')).toBe(false)
      expect(Object.hasOwn(res, 'removeHeader')).toBe(false)
    }

    // Node `appendHeader` on a missing key must not duplicate via internal `setHeader`,
    // and explicit same-value status writes must survive pending-replacement rollback
    {
      const req = new IncomingMessage(new Socket())
      const res = new ServerResponse(req)
      const request = new Request('http://nuxt/')
      Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
      const event = prepareLegacyEvent(mockEvent(request)) as LegacyH3Event
      event.res.status = 200
      event.res.headers.set('content-type', 'text/html')

      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = '<html>compressed</html>'
        event.node.res.setHeader('content-encoding', 'br')
        event.node.res.statusCode = 401
        event.node.res.statusMessage = 'Unauthorized'
      })
      hooks.hook('render:response', (_response: any, { event }: any) => {
        event.node.res.statusCode = 401
        event.node.res.statusMessage = 'Unauthorized'
        event.node.res.appendHeader('set-cookie', 'sid=error')
        throw new Error('same-status-and-append')
      })

      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('same-status-and-append')
      expect(event.res.status).toBe(401)
      expect(event.res.statusText).toBe('Unauthorized')
      expect(res.statusCode).toBe(401)
      expect(res.statusMessage).toBe('Unauthorized')
      expect(event.res.headers.get('content-encoding')).toBe(null)
      expect(event.res.headers.getSetCookie()).toEqual(['sid=error'])
      const nodeCookies = res.getHeader('set-cookie')
      expect(Array.isArray(nodeCookies) ? nodeCookies : [nodeCookies]).toEqual(['sid=error'])
      expect(Object.getOwnPropertyDescriptor(event.res, 'status')?.value).toBe(401)
      expect(Object.getOwnPropertyDescriptor(res, 'statusCode')?.value).toBe(401)
    }

    // explicit same-value `response.statusCode` assignment on a non-replacing listener survives a later throw
    {
      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any) => {
        response.body = '<html>compressed</html>'
        response.statusCode = 401
        response.statusMessage = 'Unauthorized'
      })
      hooks.hook('render:response', (response: any) => {
        response.statusCode = 401
        response.statusMessage = 'Unauthorized'
      })
      hooks.hook('render:response', () => {
        throw new Error('later-throw')
      })

      const event = mockEvent('http://nuxt/')
      event.res.status = 200
      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('later-throw')
      expect(event.res.status).toBe(401)
      expect(event.res.statusText).toBe('Unauthorized')
    }

    // bridged `appendHeader` after a raw Node-only pending write must not leak the pending cookie into Web headers
    {
      const req = new IncomingMessage(new Socket())
      const res = new ServerResponse(req)
      const request = new Request('http://nuxt/')
      Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
      const event = prepareLegacyEvent(mockEvent(request)) as any
      event.res.status = 200

      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = '<html>compressed</html>'
        event.req.runtime.node.res.setHeader('set-cookie', 'sid=pending')
      })
      hooks.hook('render:response', (_response: any, { event }: any) => {
        event.node.res.appendHeader('set-cookie', 'sid=error')
        throw new Error('raw-node-pending-append')
      })

      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('raw-node-pending-append')
      expect(event.res.headers.getSetCookie()).toEqual(['sid=error'])
      expect(event.node.res.getHeader('set-cookie')).toEqual(['sid=error'])
      const nodeCookies = res.getHeader('set-cookie')
      expect(Array.isArray(nodeCookies) ? nodeCookies : [nodeCookies]).toEqual(['sid=error'])
    }

    // bridged `appendHeader` after a pending bridged `setHeader` must re-seed a Node-only base cookie on rollback
    {
      const req = new IncomingMessage(new Socket())
      const res = new ServerResponse(req)
      res.setHeader('set-cookie', 'sid=base')
      const request = new Request('http://nuxt/')
      Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
      const event = prepareLegacyEvent(mockEvent(request)) as any
      event.res.status = 200

      const hooks = createHookable()
      observeLegacyHooks(hooks)
      hooks.hook('render:response', (response: any, { event }: any) => {
        response.body = '<html>compressed</html>'
        event.node.res.setHeader('set-cookie', 'sid=pending')
      })
      hooks.hook('render:response', (_response: any, { event }: any) => {
        event.node.res.appendHeader('set-cookie', 'sid=error')
        throw new Error('node-base-cookie-append')
      })

      await expect(applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))).rejects.toThrow('node-base-cookie-append')
      expect(event.res.headers.getSetCookie()).toEqual(['sid=base', 'sid=error'])
      expect(event.node.res.getHeader('set-cookie')).toEqual(['sid=base', 'sid=error'])
      expect(res.getHeader('set-cookie')).toEqual(['sid=base', 'sid=error'])
    }
  })

  it('intercepts real Node `ServerResponse` `write`/`end` in `render:response` before flushing to the socket', async () => {
    let serverError: unknown
    let headersSentAfterHook: boolean | undefined
    const server = createServer((req, res) => {
      void (async () => {
        res.setHeader('x-node-only', 'keep')
        const request = new Request(`http://127.0.0.1${req.url}`)
        Object.defineProperty(request, 'runtime', { value: { node: { req, res } } })
        const event = prepareLegacyEvent(mockEvent(request)) as LegacyH3Event
        event.res.status = 200
        event.res.headers.set('content-type', 'text/html')

        const hooks = createHookable()
        observeLegacyHooks(hooks)
        hooks.hook('render:response', (_response: any, { event }: any) => {
          event.node.res.setHeader('content-encoding', 'br')
          event.node.res.write('chunk')
          event.node.res.end('done')
        })

        const replaced = await applyLegacyRenderResponse(event, hooks, toRenderBody('<html>original</html>'))
        expect(replaced).toBeUndefined()
        headersSentAfterHook = res.headersSent
        const rawHeaders: string[] = []
        for (const [key, value] of event.res.headers) {
          rawHeaders.push(key, value)
        }
        res.writeHead(event.res.status ?? 200, rawHeaders)
        res.end('<html>original</html>')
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
    expect(headersSentAfterHook).toBe(false)
    expect(await clientRes.text()).toBe('<html>original</html>')
    expect(clientRes.headers.get('content-encoding')).toBe(null)
    expect(clientRes.headers.get('x-node-only')).toBe('keep')
  })
})

function createResponse (body: BodyInit | null, init?: ResponseInit) {
  if (typeof body === 'string') {
    const rendered = toRenderBody(body)
    const response = new FastResponse(rendered.bytes, init)
    rememberRenderBody(response, rendered)
    return response
  }
  const response = new FastResponse(body, init)
  if (body instanceof ReadableStream) {
    markStreamedResponse(response)
  }
  return response
}

describe('legacy `render:response` hook on a rendered response', () => {
  it('offers an error page with its own status and headers', async () => {
    const event = mockEvent('http://nuxt/missing')
    event.res.headers.set('x-from-render', 'yes')
    const page = createResponse('<html>error</html>', event.res)
    const headers = new Headers(page.headers)
    headers.set('content-type', 'text/html;charset=utf-8')
    const response = createResponse(page.body, { status: 404, statusText: 'Page Not Found', headers })

    let seen: Record<string, unknown> | undefined
    const result = await applyLegacyRenderResponseTo(event, createHooks((response) => {
      seen = { statusCode: response.statusCode, statusMessage: response.statusMessage, contentType: response.headers['content-type'] }
      response.headers['x-from-payload'] = 'yes'
    }), response, createResponse)

    expect(seen).toEqual({ statusCode: 404, statusMessage: 'Page Not Found', contentType: 'text/html;charset=utf-8' })
    expect(result.status).toBe(404)
    expect(result.statusText).toBe('Page Not Found')
    expect(result.headers.get('x-from-render')).toBe('yes')
    expect(result.headers.get('x-from-payload')).toBe('yes')
    expect(await result.text()).toBe('<html>error</html>')
  })

  it('applies a status and body replacement to a buffered response', async () => {
    const event = mockEvent('http://nuxt/')
    const response = createResponse('<html></html>', event.res)

    const result = await applyLegacyRenderResponseTo(event, createHooks((response) => {
      response.statusCode = 503
      response.statusMessage = 'Unavailable'
      response.body = response.body.replace('</html>', '<!--replaced--></html>')
    }), response, createResponse)

    expect(result.status).toBe(503)
    expect(result.statusText).toBe('Unavailable')
    expect(await result.text()).toBe('<html><!--replaced--></html>')
  })

  it('carries header changes over to a streamed response', async () => {
    const event = mockEvent('http://nuxt/')
    const headers = new Headers({ 'x-powered-by': 'Nuxt' })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2')
    const response = createResponse(new Blob(['<html></html>']).stream(), { headers })

    const result = await applyLegacyRenderResponseTo(event, createHooks((response, { event }) => {
      expect(response.body).toBeUndefined()
      delete response.headers['x-powered-by']
      event.res.headers.set('x-from-event', 'yes')
    }), response, createResponse)

    expect(isStreamedResponse(result)).toBe(true)
    expect(result.headers.has('x-powered-by')).toBe(false)
    expect(result.headers.get('x-from-event')).toBe('yes')
    expect(result.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(await result.text()).toBe('<html></html>')
  })

  it('keeps the original headers when a `render:response` listener drops a body replacement on buffered or streamed responses', async () => {
    // buffered response with non-string replacement (e.g. compression Buffer)
    {
      const event = mockEvent('http://nuxt/')
      const response = createResponse('<html>original</html>', { headers: { 'content-type': 'text/html' } })

      const result = await applyLegacyRenderResponseTo(event, createHooks((response) => {
        response.body = Buffer.from('compressed')
        response.headers['content-encoding'] = 'br'
        response.headers['content-type'] = 'application/octet-stream'
      }), response, createResponse)

      expect(result.headers.get('content-encoding')).toBe(null)
      expect(result.headers.get('content-type')).toBe('text/html')
      expect(await result.text()).toBe('<html>original</html>')
    }

    // streamed response with string replacement
    {
      const event = mockEvent('http://nuxt/')
      const response = createResponse(new Blob(['<html>streamed</html>']).stream(), { headers: { 'content-type': 'text/html' } })

      const result = await applyLegacyRenderResponseTo(event, createHooks((response) => {
        response.body = '<html>replaced</html>'
        response.headers['content-encoding'] = 'br'
      }), response, createResponse)

      expect(isStreamedResponse(result)).toBe(true)
      expect(result.headers.get('content-encoding')).toBe(null)
      expect(result.headers.get('content-type')).toBe('text/html')
      expect(await result.text()).toBe('<html>streamed</html>')
    }
  })
})
