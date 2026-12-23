/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import { $cookie } from '#app/composables/cookie'
import type { CookieOptions } from '#app/composables/cookie'

function clearCookies () {
  for (const name of Object.keys($cookie.getAll())) {
    $cookie.remove(name)
  }
}

describe('$cookie', () => {
  afterEach(clearCookies)

  it('should read, write and remove cookies', () => {
    expect($cookie.get('util-basic')).toBeUndefined()
    expect($cookie.has('util-basic')).toBe(false)

    $cookie.set('util-basic', 'a b')
    expect(document.cookie).toContain('util-basic=a%20b')
    expect($cookie.get('util-basic')).toBe('a b')
    expect($cookie.has('util-basic')).toBe(true)

    $cookie.remove('util-basic')
    expect($cookie.get('util-basic')).toBeUndefined()
  })

  it('should treat null as removal', async () => {
    $cookie.set('util-null', 'x')
    $cookie.set('util-null', null)
    // happy-dom only expires a `Max-Age=0` cookie once the clock has moved on
    await new Promise(resolve => setTimeout(resolve, 2))
    expect(document.cookie).not.toContain('util-null=')
    expect($cookie.has('util-null')).toBe(false)
  })

  it('should share encoding with useCookie', () => {
    $cookie.set('util-shared', '"quoted"')
    expect(useCookie('util-shared').value).toBe('"quoted"')

    $cookie.set('util-shared-number', 42, { encode: String })
    expect(useCookie('util-shared-number').value).toBe('42')
  })

  it('should not serialize values as JSON by default', () => {
    const writes = captureCookieWrites()
    $cookie.set('util-plain', 'true')
    $cookie.set('util-plain-object', { a: 1 } as any)
    expect([...writes]).toEqual(['util-plain=true; Path=/', 'util-plain-object=%5Bobject%20Object%5D; Path=/'])
    expect($cookie.get('util-plain')).toBe('true')
    writes.restore()
  })

  it('should support the built-in json serializer', () => {
    const json = $cookie.create({ serializer: 'json' })
    json.set('util-json-obj', { a: 1, nested: [true, 0] })
    json.set('util-json-num', 42)
    json.set('util-json-bool', false)
    json.set('util-json-str', 'hello')

    expect($cookie.get('util-json-obj')).toBe('{"a":1,"nested":[true,0]}')
    expect($cookie.get('util-json-str')).toBe('"hello"')
    expect(json.get('util-json-obj')).toEqual({ a: 1, nested: [true, 0] })
    expect(json.get('util-json-num')).toBe(42)
    expect(json.get('util-json-bool')).toBe(false)
    expect(json.get('util-json-str')).toBe('hello')

    $cookie.set('util-json-invalid', 'not-json')
    expect(json.get('util-json-invalid')).toBeUndefined()

    const useJsonCookie = createUseCookie({ serializer: 'json' })
    expect(useJsonCookie('util-json-obj').value).toEqual({ a: 1, nested: [true, 0] })
    expect(useJsonCookie('util-json-obj', { decode: v => v }).value).toBe('%7B%22a%22%3A1%2C%22nested%22%3A%5Btrue%2C0%5D%7D')
  })

  it('should override custom encode and decode defaults', () => {
    const csvOptions: CookieOptions<string[]> & { decode: (value: string | null | undefined) => string[] } = {
      encode: v => v.map(encodeURIComponent).join(','),
      decode: v => v ? v.split(',').map(decodeURIComponent) : [],
    }
    const csv = $cookie.create(csvOptions)
    csv.set('util-csv', ['a', 'b c'])
    expect($cookie.get('util-csv')).toBe('a,b c')
    expect(csv.get('util-csv')).toEqual(['a', 'b c'])
    expect(useCookie('util-csv', csvOptions).value).toEqual(['a', 'b c'])

    const custom = $cookie.create({ encode: v => `x-${v}`, decode: v => v?.slice(2) })
    custom.set('util-override', { ok: true }, { serializer: 'json' })
    expect(custom.get('util-override', { serializer: 'json' })).toEqual({ ok: true })
    expect(custom.create({ serializer: 'json' }).get('util-override')).toEqual({ ok: true })
    expect(createUseCookie({ encode: v => `x-${v}`, decode: v => v?.slice(2) })('util-override', { serializer: 'json' }).value).toEqual({ ok: true })
  })

  it('should support custom encode/decode', () => {
    $cookie.set('util-custom', 'hello', { encode: v => `x-${v}` })
    expect($cookie.get('util-custom', { decode: v => v?.slice(2) })).toBe('hello')
  })

  it('should call onChange listeners until they are stopped', () => {
    const values: unknown[] = []
    const stop = $cookie.onChange('util-change', value => values.push(value))
    const dispatch = (changed: { name: string, value: string }[], deleted: { name: string }[] = []) =>
      cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed, deleted }))

    dispatch([{ name: 'util-change', value: 'a%20b' }])
    dispatch([{ name: 'util-other', value: 'x' }])
    dispatch([], [{ name: 'util-change' }])
    stop()
    dispatch([{ name: 'util-change', value: 'after-stop' }])

    expect(values).toEqual(['a b', undefined])
  })

  it('should pass undefined without invoking decode when a cookie is deleted', () => {
    const decode = vi.fn((value: string | null | undefined) => Number(value))
    const values: unknown[] = []
    const stop = $cookie.onChange('util-change-number', value => values.push(value), { decode })

    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name: 'util-change-number', value: '42' }], deleted: [] }))
    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [], deleted: [{ name: 'util-change-number' }] }))
    stop()

    expect(values).toEqual([42, undefined])
    expect(decode).toHaveBeenCalledTimes(1)
  })

  it('should stop onChange listeners with the current effect scope', () => {
    const values: unknown[] = []
    const scope = effectScope()
    scope.run(() => $cookie.onChange('util-change-scope', value => values.push(value)))
    const dispatch = (value: string) =>
      cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name: 'util-change-scope', value }], deleted: [] }))

    dispatch('before')
    scope.stop()
    dispatch('after')

    expect(values).toEqual(['before'])
  })

  it('should decode onChange values with the instance options', () => {
    const values: unknown[] = []
    const stop = $cookie.create({ serializer: 'json' }).onChange('util-change-json', value => values.push(value))
    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name: 'util-change-json', value: '%7B%22a%22%3A1%7D' }], deleted: [] }))
    stop()
    expect(values).toEqual([{ a: 1 }])
  })

  it('should create instances with merged defaults', () => {
    const writes = captureCookieWrites()
    const base = $cookie.create({ path: '/', maxAge: 60, encode: v => `x-${v}`, decode: v => v?.slice(2) })
    const child = base.create({ sameSite: 'lax' })

    child.set('util-create', 'hi')
    expect(writes.at(-1)).toBe('util-create=x-hi; Max-Age=60; Path=/; SameSite=Lax')
    expect(child.get('util-create')).toBe('hi')

    child.set('util-create', 'hi', { maxAge: 10, encode: v => `y-${v}` })
    expect(writes.at(-1)).toBe('util-create=y-hi; Max-Age=10; Path=/; SameSite=Lax')
    writes.restore()
  })

  it('should share options between $cookie and useCookie', async () => {
    const options = { encode: (v: string | null | undefined) => `x-${v}`, decode: (v: string | null | undefined) => v?.slice(2) }
    const prefixed = $cookie.create(options)
    const usePrefixedCookie = createUseCookie(options)

    usePrefixedCookie('util-ref').value = 'hi'
    await nextTick()
    expect($cookie.get('util-ref', { decode: v => v })).toBe('x-hi')
    expect(prefixed.get('util-ref')).toBe('hi')
    expect(usePrefixedCookie('util-ref', { decode: v => v }).value).toBe('x-hi')
  })

  it('should support dynamic expires getters on $cookie and omit expires on remove', () => {
    const writes = captureCookieWrites()
    const expires = vi.fn(() => new Date('2099-01-01T00:00:00.000Z'))
    const instance = $cookie.create({ expires })

    instance.set('util-exp', 'value')
    expect(expires).toHaveBeenCalledTimes(1)
    expect(writes.at(-1)).toBe('util-exp=value; Path=/; Expires=Thu, 01 Jan 2099 00:00:00 GMT')

    expires.mockReturnValue(new Date('2099-01-02T00:00:00.000Z'))
    instance.set('util-exp', 'value')
    expect(expires).toHaveBeenCalledTimes(2)
    expect(writes.at(-1)).toBe('util-exp=value; Path=/; Expires=Fri, 02 Jan 2099 00:00:00 GMT')

    instance.remove('util-exp')
    expect(writes.at(-1)).toBe('util-exp=; Max-Age=0; Path=/')
    writes.restore()
  })

  it('should include __proto__ as an own property in getAll', () => {
    $cookie.set('__proto__', 'safe')
    const all = $cookie.getAll()
    expect(Object.prototype.hasOwnProperty.call(all, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(all, '__proto__')?.value).toBe('safe')
  })
})

function captureCookieWrites () {
  let target: any = document
  let descriptor: PropertyDescriptor | undefined
  while (target && !descriptor) {
    descriptor = Object.getOwnPropertyDescriptor(target, 'cookie')
    if (!descriptor) { target = Object.getPrototypeOf(target) }
  }
  const writes: string[] = []
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => descriptor!.get!.call(document),
    set (value) {
      writes.push(value)
      descriptor!.set!.call(document, value)
    },
  })
  return Object.assign(writes, { restore: () => { delete (document as any).cookie } })
}
