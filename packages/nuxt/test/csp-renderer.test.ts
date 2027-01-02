import { createHash } from 'node:crypto'
import { createHead } from 'unhead/server'
import { createStreamableHead, renderSSRHeadSuspenseChunk } from 'unhead/stream/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompiledCSP } from '@nuxt/schema'
import type { NuxtSSRContext } from '#app/types'
import { isExecutableScriptType, stampNonce } from '../src/csp/runtime/tags.ts'
import { allowInlineScripts, applyCsp, clearCspNonceIfStored, createCspRenderState } from '../src/runtime/server/renderer/csp.ts'
import { renderErrorResponse } from '../src/runtime/server/renderer/error-page.ts'
import type { NuxtRendererOptions, RendererEvent } from '../src/runtime/server/renderer/runtime.ts'

const POLICY: CompiledCSP = {
  headerName: 'content-security-policy',
  nonce: 'script-src \'strict-dynamic\' \'nuxt-script\'; style-src \'self\' \'nuxt-style\'',
  hash: 'script-src \'self\' \'nuxt-script\'; style-src \'self\' \'nuxt-style\'',
}

const config = vi.hoisted(() => ({ policy: undefined as unknown }))
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<typeof import('nuxt/internal/renderer-config')>(),
  NUXT_CSP: true,
  get NUXT_CSP_POLICY () { return config.policy },
}))

const sha256 = (content: string) => `'sha256-${createHash('sha256').update(content).digest('base64')}'`

function createEvent (headers?: HeadersInit) {
  return { context: {}, res: { headers: new Headers(headers) } } as unknown as RendererEvent
}

function createContext (head: unknown = createHead({ disableDefaults: true })) {
  return { head } as NuxtSSRContext
}

async function render (input: Record<string, unknown>, { event = createEvent(), rules = {} } = {}) {
  const context = createContext()
  const state = createCspRenderState(event, context, rules)
  context.head.push(input)
  const { headTags } = (context.head as ReturnType<typeof createHead>).render()
  return { headTags: await applyCsp(state, event, headTags), state, context, policy: event.res.headers.get('content-security-policy')! }
}

beforeEach(() => {
  vi.unstubAllGlobals()
  config.policy = POLICY
})

describe('stampNonce', () => {
  it.each([undefined, '', 'module', 'importmap', 'speculationrules', 'text/javascript', 'Application/JavaScript; charset=utf-8'])('treats a script of type %o as executable', (type) => {
    expect(isExecutableScriptType(type)).toBe(true)
  })

  it.each(['application/json', 'application/ld+json', 'text/plain', 'text/template'])('treats a script of type %o as data', (type) => {
    expect(isExecutableScriptType(type)).toBe(false)
  })

  it.each([
    [{ rel: 'stylesheet' }, true],
    [{ rel: 'alternate StyleSheet ' }, true],
    [{ rel: 'modulepreload' }, true],
    [{ rel: 'preload', as: 'script' }, true],
    [{ rel: 'preload', as: 'Style' }, true],
    [{ rel: 'preload', as: 'font' }, false],
    [{ rel: 'canonical' }, false],
    [{}, false],
  ])('stamps a link with %o: %s', (props: Record<string, string>, isStamped) => {
    stampNonce('link', props, 'NONCE')
    expect('nonce' in props).toBe(isStamped)
  })
})

describe('server-rendered CSP', () => {
  it('allows tags with a nonce for each request', async () => {
    const input = { meta: [{ charset: 'utf-8' }], script: [{ src: '/a.js' }, { innerHTML: 'run()' }, { type: 'application/json', innerHTML: '{}' }], style: ['.a{}'] }
    const { headTags, policy, state, context } = await render(input)

    expect(state.nonce).toMatch(/^[\w+/]{22}==$/)
    expect(context['~cspNonce']).toBe(state.nonce)
    expect(policy).toBe(`script-src 'strict-dynamic' 'nonce-${state.nonce}'; style-src 'self' 'nonce-${state.nonce}'`)
    expect(headTags).toContain(`<meta charset="utf-8">\n<meta property="csp-nonce" nonce="${state.nonce}">`)
    expect(headTags.split(`nonce="${state.nonce}"`)).toHaveLength(5)
    expect(headTags).toContain('<script type="application/json">')
    expect((await render(input)).state.nonce).not.toBe(state.nonce)
  })

  it.each([{ cache: {} }, { swr: true }, { isr: 60 }])('allows inline tags by hash on a route with %o', async (rules) => {
    const { headTags, policy, state } = await render({
      script: [{ src: '/a.js' }, { innerHTML: 'run("</script>")\r\n' }, { type: 'application/json', innerHTML: '{}' }],
      style: ['.a{}', '.a{}'],
    }, { rules })

    expect(state.nonce).toBeUndefined()
    expect(headTags).not.toContain('nonce')
    expect(policy).toBe(`script-src 'self' ${sha256('run("<\\/script>")\n')}; style-src 'self' ${sha256('.a{}')}`)
  })

  it.each([
    { 'cache-control': 'public, s-maxage=600' },
    { 'Cache-Control': 'max-age=600' },
    { 'cache-control': 'public' },
    { 'cache-control': 's-maxage=0, stale-while-revalidate=60' },
    { 'cache-control': 'private="x-user", max-age=600' },
    { 'cache-control': 'private', 'CDN-Cache-Control': 'public, max-age=600' },
    { 'Netlify-CDN-Cache-Control': 's-maxage=600' },
    { 'Surrogate-Control': 'max-age=600' },
  ])('allows inline tags by hash when a shared cache can store a response with %j', async (headers) => {
    for (const { policy, state } of [await render({}, { rules: { headers } }), await render({}, { event: createEvent(Object.entries(headers) as Array<[string, string]>) })]) {
      expect(state.nonce).toBeUndefined()
      expect(policy).not.toContain('nonce-')
    }
  })

  it.each([
    { 'cache-control': 'private, max-age=600' },
    { 'cache-control': 'no-store' },
    { 'cache-control': 'no-cache' },
    { 'cache-control': 'public, max-age=0, must-revalidate' },
    { 'x-powered-by': 'public, max-age=600' },
  ])('uses a nonce when a shared cache cannot reuse a response with %j', async (headers) => {
    expect((await render({}, { rules: { headers } })).state.nonce).toBeTruthy()
  })

  it.each([
    { cacheControl: 'public, s-maxage=600', stored: true },
    { cacheControl: 'private, max-age=600', stored: false },
  ])('resolves the nonce of deferred head tags after the page sets Cache-Control: $cacheControl', async ({ cacheControl, stored }) => {
    const event = createEvent()
    const context = createContext()
    const state = createCspRenderState(event, context, {})
    const nonce = state.nonce
    expect(nonce).toBeTruthy()
    expect(context['~cspNonce']).toBe(nonce)

    const readNonce = vi.fn(() => context['~cspNonce'])
    context.head.push(() => ({ style: [{ innerHTML: '.late{}', nonce: readNonce() }] }))
    event.res.headers.set('cache-control', cacheControl)
    clearCspNonceIfStored(state, event, context, {})

    const expectedNonce = stored ? undefined : nonce
    expect(state.nonce).toBe(expectedNonce)
    expect(context['~cspNonce']).toBe(expectedNonce)
    expect(event.context).toMatchObject({ nuxt: { '~cspNonce': nonce } })

    const { headTags } = context.head.render()
    await applyCsp(state, event, headTags)
    const policy = event.res.headers.get('content-security-policy')
    expect(readNonce).toHaveReturnedWith(expectedNonce)
    if (stored) {
      expect(headTags).not.toContain('nonce')
      expect(policy).toContain(`style-src 'self' ${sha256('.late{}')}`)
    } else {
      expect(headTags).toContain(`<style nonce="${nonce}">.late{}</style>`)
      expect(policy).toContain(`style-src 'self' 'nonce-${nonce}'`)
    }
  })

  it('keeps using hashes if the page removes a shared cache header during rendering', () => {
    const event = createEvent({ 'cache-control': 'public' })
    const context = createContext()
    const state = createCspRenderState(event, context, {})
    expect(state.nonce).toBeUndefined()

    event.res.headers.delete('cache-control')
    clearCspNonceIfStored(state, event, context, {})
    expect(state.nonce).toBeUndefined()
    expect(context['~cspNonce']).toBeUndefined()
  })

  it('uses hashes when there is no nonce policy', async () => {
    config.policy = { ...POLICY, nonce: undefined }
    expect((await render({ script: [{ innerHTML: 'run()' }] })).policy).toContain(sha256('run()'))
  })

  it('allows the scripts of markup the renderer adds', async () => {
    const event = createEvent()
    const state = createCspRenderState(event, createContext(), { swr: true } as object)
    allowInlineScripts(state, '<div></div><script type="module">badge()</script>')
    await applyCsp(state, event, '')
    expect(event.res.headers.get('content-security-policy')).toContain(sha256('badge()'))
  })

  it('keeps a policy the app set', async () => {
    const event = createEvent({ 'content-security-policy': 'default-src *' })
    expect((await render({}, { event })).policy).toBe('default-src *')
  })

  it('replaces the policy of a failed render on the same event, and keeps its nonce', async () => {
    const event = createEvent()
    const first = await render({}, { event })
    expect((await render({}, { event })).policy).toBe(first.policy)

    const cached = { event: createEvent(), rules: { swr: true } }
    await render({ script: [{ innerHTML: 'page()' }] }, cached)
    const { policy } = await render({ script: [{ innerHTML: 'error()' }] }, cached)
    expect(policy).toContain(sha256('error()'))
    expect(policy).not.toContain(sha256('page()'))
  })

  it('adds a `<meta>` policy with hashes to a prerendered page', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
    config.policy = { ...POLICY, meta: 'script-src \'self\' \'nuxt-script\'' }
    const meta = (sources: string) => `<meta http-equiv="Content-Security-Policy" content="script-src 'self' ${sources}">`

    const { headTags, policy, state } = await render({ meta: [{ charset: 'utf-8' }], script: [{ innerHTML: 'run()' }] })
    expect(state.nonce).toBeUndefined()
    expect(policy).toBeNull()
    expect(headTags).toContain(`<meta charset="utf-8">${meta(sha256('run()'))}`)
    expect((await render({ title: 'Page' })).headTags).toBe(`${meta('')}<title>Page</title>`)

    const description = await render({ script: [{ src: 'https://a.test/a.js' }], meta: [{ name: 'description', content: 'a charset=utf-8 b' }] })
    expect(description.headTags.startsWith(meta(''))).toBe(true)

    config.policy = POLICY
    expect((await render({ title: 'Page' })).headTags).toBe('<title>Page</title>')
  })

  it.each(['content-security-policy', 'content-security-policy-report-only'] as const)('replaces the `%s` of a failed render on the static error page', async (headerName) => {
    config.policy = { ...POLICY, headerName, hash: `${POLICY.hash}; style-src-attr 'unsafe-inline'; frame-ancestors 'none'; upgrade-insecure-requests` }
    const event = Object.assign(createEvent(), { url: new URL('http://localhost/') })
    const runtime = { createResponse: (body: BodyInit, init: ResponseInit) => new Response(body, init) } as unknown as NuxtRendererOptions
    const { headers } = await renderErrorResponse(runtime, event, new Error('page'), () => Promise.reject(new Error('error page')))

    const embedded = Object.assign(createEvent({ [headerName]: 'default-src \'self\'; frame-ancestors https://app.example' }), { url: event.url })
    const kept = await renderErrorResponse(runtime, embedded, new Error('page'), () => Promise.reject(new Error('error page')))
    expect(kept.headers.get(headerName)).toBe('default-src \'none\'; style-src \'unsafe-inline\', frame-ancestors https://app.example')

    const policies = [...headers].filter(([name]) => name.startsWith('content-security-policy'))
    expect(policies).toEqual([[headerName, 'default-src \'none\'; style-src \'unsafe-inline\', frame-ancestors \'none\'; upgrade-insecure-requests']])
  })

  it('stamps tags that are pushed while streaming', () => {
    const { head } = createStreamableHead()
    const { nonce } = createCspRenderState(createEvent(), createContext(head), {})
    head.push({ script: [{ innerHTML: 'late()' }], style: ['.late{}'], link: [{ rel: 'canonical', href: '/' }] })
    head.push((() => ({ script: ['later()'] })) as never)
    expect(renderSSRHeadSuspenseChunk(head).split(`"nonce":"${nonce}"`)).toHaveLength(4)
  })
})
