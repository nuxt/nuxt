import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import type { $cookie as DollarCookie, useCookie as UseCookie, UseCookieOptions } from '../src/app/composables/cookie.ts'

const nuxtApp = vi.hoisted(() => ({} as Record<string, any>))
const context = vi.hoisted(() => ({ nuxtApp: undefined as Record<string, any> | undefined }))

vi.mock('#app/nuxt', () => ({
  useNuxtApp: () => {
    if (!context.nuxtApp) { throw new Error('outside of the Nuxt context') }
    return context.nuxtApp
  },
  tryUseNuxtApp: () => context.nuxtApp,
}))

vi.mock('../src/app/composables/ssr', () => ({
  useRequestEvent: (app: Record<string, any>) => app.ssrContext.event,
}))

let useCookie: typeof UseCookie
let $cookie: typeof DollarCookie

beforeAll(async () => {
  vi.stubGlobal('__TEST_SERVER__', true)
  vi.stubGlobal('__TEST_DEV__', true)
  vi.stubGlobal('__TEST_TEST__', true)
  ;({ useCookie, $cookie } = await import('../src/app/composables/cookie.ts'))
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useCookie in a streamed render', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const lateWrites = () => warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E7012')).length
  const setCookies = () => nuxtApp.ssrContext.event.res.headers.getSetCookie() as string[]

  function sendHeaders () {
    nuxtApp._cookieWriters?.forEach((write: () => void) => write())
    nuxtApp.ssrContext['~headersSent'] = true
  }
  const finishRender = () => nuxtApp.hooks.callHook('app:rendered')

  beforeEach(() => {
    warn.mockClear()
    context.nuxtApp = nuxtApp
    for (const key in nuxtApp) { delete nuxtApp[key] }
    nuxtApp.hooks = createHooks()
    nuxtApp.runWithContext = (fn: () => any) => fn()
    nuxtApp.ssrContext = {
      event: {
        req: new Request('http://localhost/', { headers: { cookie: 'shared=A; refreshed=A' } }),
        res: { headers: new Headers() },
      },
    }
  })

  it('reports a cookie assigned after the headers are sent', async () => {
    const cookie = useCookie('late')
    sendHeaders()
    cookie.value = 'B'
    await finishRender()

    expect(setCookies()).toEqual([])
    expect(lateWrites()).toBe(1)
    expect(warn.mock.calls[0]!.join(' ')).toContain('`late`')
  })

  it('reports an object cookie mutated after the headers are sent', async () => {
    const cookie = useCookie<{ count: number }>('object', { serializer: 'json' })
    cookie.value = { count: 1 }
    sendHeaders()
    cookie.value!.count = 2
    await finishRender()

    expect(setCookies()).toEqual([`object=${encodeURIComponent('{"count":1}')}; Path=/`])
    expect(lateWrites()).toBe(1)
  })

  it('reports a `refresh` cookie reassigned after the headers are sent', async () => {
    const cookie = useCookie('refreshed', { refresh: true })
    sendHeaders()
    cookie.value = 'A'
    await finishRender()

    expect(setCookies()).toEqual([])
    expect(lateWrites()).toBe(1)
  })

  it('does not report an absent cookie that defaults to `null` after the headers are sent', async () => {
    sendHeaders()
    useCookie('absent', { default: () => null })
    await finishRender()

    expect(lateWrites()).toBe(0)
  })

  it('does not report cookies assigned before the headers are sent', async () => {
    const unchanged = useCookie('shared')
    useCookie('shared').value = 'B'
    useCookie('refreshed', { refresh: true }).value = 'A'
    sendHeaders()
    await finishRender()

    expect(unchanged.value).toBe('A')
    expect(setCookies()).toEqual(['shared=B; Path=/', 'refreshed=A; Path=/'])
    expect(lateWrites()).toBe(0)
  })

  it('reports imperative $cookie writes made after the headers are sent', () => {
    sendHeaders()
    $cookie.set('late-set', 'B')
    $cookie.remove('shared')

    expect(setCookies()).toEqual([])
    expect(lateWrites()).toBe(2)
    expect($cookie.has('late-set')).toBe(false)
    expect($cookie.get('shared')).toBe('A')
  })

  it.each([{ maxAge: 0 }, { expires: new Date(0) }])('does not retain expired imperative writes in the server jar: %o', (options) => {
    $cookie.set('expired-jar', 'live')
    $cookie.set('expired-jar', 'expired', options)

    expect($cookie.has('expired-jar')).toBe(false)
    expect($cookie.get('expired-jar')).toBeUndefined()
  })

  it('does not let an earlier useCookie write overwrite a later $cookie.set or $cookie.remove', async () => {
    const withDefault = useCookie('override-default', { default: () => 'default' })
    expect(withDefault.value).toBe('default')
    $cookie.set('override-default', 'from-util')

    const mutated = useCookie('override-mutated')
    mutated.value = 'from-ref'
    $cookie.remove('override-mutated')

    const finalRef = useCookie('util-then-ref')
    finalRef.value = 'from-ref'
    $cookie.set('util-then-ref', 'from-util')
    finalRef.value = 'from-ref'

    await finishRender()

    expect(setCookies()).toEqual([
      'override-default=from-util; Path=/',
      'util-then-ref=from-ref; Path=/',
    ])
  })

  it('preserves pending SSR cookies at a different path when an imperative write shares the name', async () => {
    useCookie('preference', { path: '/', default: () => 'root' })
    $cookie.set('preference', 'scoped', { path: '/scoped' })
    await finishRender()

    expect(setCookies().sort()).toEqual([
      'preference=root; Path=/',
      'preference=scoped; Path=/scoped',
    ])
  })

  it('does not suppress a pending ref write when a later imperative write throws', async () => {
    const cookie = useCookie('failed-imperative')
    cookie.value = 'from-ref'
    expect(() => $cookie.set('failed-imperative', 'bad', { maxAge: Number.NaN })).toThrow()

    await finishRender()

    expect(setCookies()).toEqual(['failed-imperative=from-ref; Path=/'])
  })

  it('writes a ref assignment that restores the initial value after an imperative write', async () => {
    const cookie = useCookie('shared')
    expect(cookie.value).toBe('A')
    $cookie.set('shared', 'B')
    cookie.value = 'A'

    const untouched = useCookie('refreshed')
    expect(untouched.value).toBe('A')
    $cookie.set('refreshed', 'B')

    await finishRender()

    expect(setCookies()).toEqual([
      'refreshed=B; Path=/',
      'shared=A; Path=/',
    ])
  })

  it('does not overwrite an imperative write when a later ref assignment throws during encoding', async () => {
    const cookie = useCookie('shared')
    $cookie.set('shared', 'B')
    expect(() => { cookie.value = '\uD800' }).toThrow()

    await finishRender()

    expect(cookie.value).toBe('A')
    expect(setCookies()).toEqual(['shared=B; Path=/'])
  })

  it('sends separate Set-Cookie headers for refs with the same name and different paths', async () => {
    const root = useCookie('scoped-dedupe', { path: '/' })
    const admin = useCookie('scoped-dedupe', { path: '/admin' })
    root.value = 'same'
    admin.value = 'same'
    await finishRender()

    expect(setCookies().sort()).toEqual([
      'scoped-dedupe=same; Path=/',
      'scoped-dedupe=same; Path=/admin',
    ])
  })

  it('does not miss an externally appended Set-Cookie header when replacing an earlier cookie', () => {
    $cookie.set('first', '1')
    nuxtApp.ssrContext.event.res.headers.append('set-cookie', 'external=from-middleware; Path=/')
    $cookie.set('first', '2')

    expect($cookie.get('first')).toBe('2')
    expect($cookie.get('external')).toBe('from-middleware')
    expect($cookie.has('external')).toBe(true)
  })

  it('scopes refresh tracking by path so assigning one ref does not refresh another path', async () => {
    const root = useCookie('refreshed', { path: '/', refresh: true, maxAge: 60 })
    useCookie('refreshed', { path: '/admin', refresh: true, maxAge: 60 })
    root.value = 'A'

    await finishRender()

    expect(setCookies()).toEqual(['refreshed=A; Max-Age=60; Path=/'])
  })

  it('invalidates server ref dedupe when an imperative write runs between flushes', async () => {
    const first = useCookie('interleaved')
    first.value = 'A'

    const laterRefs: Array<ReturnType<typeof useCookie>> = []
    nuxtApp.hooks.hookOnce('app:rendered', () => {
      $cookie.remove('interleaved')
      laterRefs[0]!.value = 'A'
    })
    laterRefs.push(useCookie('interleaved'))

    await finishRender()

    expect(setCookies()).toEqual(['interleaved=A; Path=/'])
  })

  it('omits inherited expires when removing a cookie on the server', () => {
    const scoped = $cookie.create({ expires: new Date('2099-01-01T00:00:00.000Z') })
    scoped.remove('shared')

    expect(setCookies()).toEqual(['shared=; Max-Age=0; Path=/'])
  })

  it.each([
    ['without a $cookie instance', () => undefined],
    ['with an instance from $cookie.create()', () => $cookie.create({ maxAge: 60 })],
    ['with a hand-written instance', () => ({
      options: { maxAge: 60 },
      has: (name: string) => $cookie.has(name),
      get: (name: string) => $cookie.get(name),
      set: (name: string, value: string | null | undefined) => $cookie.set(name, value, { maxAge: 60 }),
      onChange: () => () => {},
    })],
  ])('writes cookies of overlapping requests outside the Nuxt context %s', async (_, createInstance) => {
    const options: UseCookieOptions = { $cookie: createInstance() }
    const render = (id: string) => {
      const app: Record<string, any> = {
        hooks: createHooks(),
        ssrContext: {
          event: {
            req: new Request('http://localhost/', { headers: { cookie: `request=${id}` } }),
            res: { headers: new Headers() },
          },
        },
      }
      context.nuxtApp = app
      const refs = [useCookie('request', options), useCookie('request', options)] as const
      context.nuxtApp = undefined
      return { app, refs }
    }

    const first = render('a')
    const second = render('b')
    expect(first.refs.map(ref => ref.value)).toEqual(['a', 'a'])
    expect(second.refs.map(ref => ref.value)).toEqual(['b', 'b'])

    second.refs[0].value = 'b-first'
    second.refs[1].value = 'b-updated'
    first.refs[0].value = 'a-first'
    first.refs[1].value = 'a-updated'
    await Promise.all([first.app.hooks.callHook('app:rendered'), second.app.hooks.callHook('app:rendered')])

    const attributes = options.$cookie ? '; Max-Age=60; Path=/' : '; Path=/'
    expect(first.app.ssrContext.event.res.headers.getSetCookie()).toEqual([`request=a-updated${attributes}`])
    expect(second.app.ssrContext.event.res.headers.getSetCookie()).toEqual([`request=b-updated${attributes}`])
    expect(Object.values(first.app._cookies)).toEqual(['a-updated'])
    expect(Object.values(second.app._cookies)).toEqual(['b-updated'])
  })

  it('supports custom class instances with custom encode and decode on the server', async () => {
    nuxtApp.ssrContext.event.req = new Request('http://localhost/', {
      headers: { cookie: 'locale-unchanged=de-DE; locale-updated=de-DE; locale-cleared=de-DE' },
    })

    const encode = vi.fn((value: Intl.Locale) => value.toString())
    const codec = {
      decode: (value: string | null | undefined) => new Intl.Locale(value!),
      encode,
    }

    const unchanged = useCookie('locale-unchanged', codec)
    expect(unchanged.value).toBeInstanceOf(Intl.Locale)
    expect(unchanged.value?.toString()).toBe('de-DE')

    const updated = useCookie('locale-updated', codec)
    const duplicate = useCookie('locale-updated', codec)
    updated.value = new Intl.Locale('fr-FR')
    duplicate.value = new Intl.Locale('fr-FR')

    const withDefault = useCookie('locale-default', {
      ...codec,
      default: () => new Intl.Locale('en-US'),
    })
    expect(withDefault.value).toBeInstanceOf(Intl.Locale)

    const cleared = useCookie('locale-cleared', codec)
    cleared.value = undefined

    await finishRender()

    expect(setCookies().sort()).toEqual([
      'locale-cleared=; Max-Age=0; Path=/',
      'locale-default=en-US; Path=/',
      'locale-updated=fr-FR; Path=/',
    ])
    expect(warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E7006'))).toHaveLength(0)
    expect(encode.mock.calls.every(([value]) => value instanceof Intl.Locale)).toBe(true)
  })

  it('does not rewrite decoded values whose serialized representation is unchanged', async () => {
    nuxtApp.ssrContext.event.req = new Request('http://localhost/', {
      headers: { cookie: 'projected=one' },
    })
    const cookie = useCookie('projected', {
      decode: value => ({ stored: value!, local: 0 }),
      encode: (value: { stored: string, local: number }) => value.stored,
    })
    cookie.value = { stored: 'one', local: 1 }

    await finishRender()

    expect(cookie.value).toEqual({ stored: 'one', local: 1 })
    expect(setCookies()).toEqual([])
    expect(lateWrites()).toBe(0)
  })

  it('reports NUXT_E7006 with encoded strings when conflicting class instances are written', async () => {
    const codec = {
      decode: (value: string | null | undefined) => new Intl.Locale(value!),
      encode: (value: Intl.Locale) => value.toString(),
    }

    const first = useCookie('locale-conflict', codec)
    const second = useCookie('locale-conflict', codec)
    first.value = new Intl.Locale('de-DE')
    second.value = new Intl.Locale('fr-FR')

    await finishRender()

    const conflictWarnings = warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E7006'))
    expect(conflictWarnings).toHaveLength(1)
    expect(conflictWarnings[0]!.join(' ')).toContain('`de-DE`')
    expect(conflictWarnings[0]!.join(' ')).toContain('`fr-FR`')
  })

  it('reports NUXT_E7012 without throwing when an object cookie becomes unencodable after headers are sent', async () => {
    const cookie = useCookie<Record<string, any>>('circular', { serializer: 'json' })
    cookie.value = { count: 1 }
    sendHeaders()
    cookie.value!.self = cookie.value

    await finishRender()
    expect(lateWrites()).toBe(1)
  })

  it('does not throw when an untouched decoded object fails encoding on the server', async () => {
    nuxtApp.ssrContext.event.req = new Request('http://localhost/', {
      headers: { cookie: 'unencodable=1' },
    })
    const cookie = useCookie('unencodable', {
      decode: () => ({ id: 1n }),
      encode: value => JSON.stringify(value),
    })

    expect(cookie.value).toEqual({ id: 1n })
    await finishRender()
    expect(setCookies()).toEqual([])
  })

  it('deletes an existing JSON-null cookie on the server while keeping absent null defaults as no-ops', async () => {
    nuxtApp.ssrContext.event.req = new Request('http://localhost/', {
      headers: { cookie: 'present-null=null; overwritten-null=null' },
    })

    const present = useCookie('present-null', { serializer: 'json' })
    const overwritten = useCookie<string | undefined>('overwritten-null', { serializer: 'json' })
    const absent = useCookie('absent-null', { serializer: 'json', default: () => null })

    expect(present.value).toBeUndefined()
    expect(absent.value).toBeNull()
    overwritten.value = 'null'

    await finishRender()

    expect(setCookies().sort()).toEqual([
      `overwritten-null=${encodeURIComponent('"null"')}; Path=/`,
      'present-null=; Max-Age=0; Path=/',
    ])
  })

  it('does not let an untouched ref whose cookie decodes to undefined delete a sibling write', async () => {
    nuxtApp.ssrContext.event.req = new Request('http://localhost/', {
      headers: { cookie: 'legacy=not-json' },
    })

    const writer = useCookie<{ v: number } | undefined>('legacy', { serializer: 'json' })
    const reader = useCookie<{ v: number } | undefined>('legacy', { serializer: 'json' })
    writer.value = { v: 2 }

    expect(reader.value).toBeUndefined()
    await finishRender()

    expect(setCookies()).toEqual([`legacy=${encodeURIComponent('{"v":2}')}; Path=/`])
    expect(warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E7006'))).toHaveLength(0)
  })
})
