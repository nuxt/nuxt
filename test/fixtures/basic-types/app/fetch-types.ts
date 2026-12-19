import type { AnyServerRouteMethod, AsyncData, FetchOptions, NuxtError, UseFetchOptions } from '#app'
import type { FetchOptions as OFetchOptions } from 'ofetch'
import type { MaybeRefOrGetter } from 'vue'
import { expectTypeOf } from 'vitest'

export async function probe () {
  // a route the fixture serves
  const hello = await $fetch('/api/hello')
  expectTypeOf(hello).toEqualTypeOf<string>()

  // the nested-parameter route this build fixes
  const nested = await $fetch('/api/users/1/posts/2')
  expectTypeOf(nested).toEqualTypeOf<{ userId: string, postId: string }>()

  // a typo must be rejected
  // @ts-expect-error no GET route matches '/api/helo'
  await $fetch('/api/helo')

  // query strings and trailing slashes are tolerated
  const query = await $fetch('/api/hello?a=1')
  expectTypeOf(query).toEqualTypeOf<string>()

  // a method the route does not answer. `/api/hello` is registered without one, so it answers
  // every method; `/api/hey` is `index.get.ts` and answers only GET
  await $fetch('/api/hello', { method: 'put' })
  // @ts-expect-error no PUT route matches '/api/hey'
  await $fetch('/api/hey', { method: 'put' })

  // the default method is GET, so a route that answers only POST is not fetchable without one
  // @ts-expect-error no GET route matches '/api/validated'
  await $fetch('/api/validated')
  // @ts-expect-error no GET route matches '/api/validated'
  await $fetch.raw('/api/validated')
  // @ts-expect-error no GET route matches '/api/validated'
  useFetch('/api/validated')

  // uppercase methods infer
  const validated = await $fetch('/api/validated', { method: 'POST', body: { title: 'a', count: 1 } })
  // @ts-expect-error `count` is not a string
  await $fetch('/api/validated', { method: 'POST', body: { title: 'a', count: 'no' } })
  // @ts-expect-error the route validates a body, so it cannot be omitted
  await $fetch('/api/validated', { method: 'POST' })
  expectTypeOf<typeof validated>().not.toBeUnknown()

  // an absolute URL is not Nuxt's to describe, so any method is accepted
  await $fetch('https://example.com/x', { method: 'post' })

  // an explicit response type still overrides
  const overridden = await $fetch<{ mine: true }>('/api/hello')
  expectTypeOf(overridden).toEqualTypeOf<{ mine: true }>()

  // a runtime path is passed through
  const runtime: string = '/api/hello'
  const opaque = await $fetch(runtime, { query: { a: 1 } })
  expectTypeOf(opaque).toEqualTypeOf<unknown>()

  // useFetch resolves and rejects the same way
  const { data } = useFetch('/api/hello')
  expectTypeOf(data.value).toEqualTypeOf<string | undefined>()
  // @ts-expect-error no GET route matches '/api/helo'
  useFetch('/api/helo')

  // a nitro v2 cached handler is typed by the handler it caches
  expectTypeOf(await $fetch('/api/cached')).toEqualTypeOf<{ cached: boolean, at: string }>()
  expectTypeOf(useFetch('/api/cached').data.value).toEqualTypeOf<{ cached: boolean, at: string } | undefined>()
  expectTypeOf(useLazyFetch('/api/cached').data.value).toEqualTypeOf<{ cached: boolean, at: string } | undefined>()

  // and so is one cached with `defineCachedHandler`
  expectTypeOf(await $fetch('/api/cached-v3')).toEqualTypeOf<{ cached: boolean, at: string }>()
  expectTypeOf(useFetch('/api/cached-v3').data.value).toEqualTypeOf<{ cached: boolean, at: string } | undefined>()
  expectTypeOf(useLazyFetch('/api/cached-v3').data.value).toEqualTypeOf<{ cached: boolean, at: string } | undefined>()
}

declare const runtimeBase: string

/** A `baseURL` is prepended before the request is made, so it is part of the route resolved. */
export async function baseURLProbe () {
  expectTypeOf(await $fetch('/hello', { baseURL: '/api' })).toEqualTypeOf<string>()
  expectTypeOf(await $fetch('/hello', { baseURL: '/api/' })).toEqualTypeOf<string>()
  expectTypeOf(await $fetch('/users/1/posts/2', { baseURL: '/api' })).toEqualTypeOf<{ userId: string, postId: string }>()
  expectTypeOf(useFetch('/hello', { baseURL: '/api' }).data.value).toEqualTypeOf<string | undefined>()

  // the path as written is not resolved on its own, so the double prefix is an error
  // @ts-expect-error no GET route matches '/api/api/hello'
  await $fetch('/api/hello', { baseURL: '/api' })
  // and so is a method the resolved route does not answer
  // @ts-expect-error no PUT route matches '/api/hey'
  await $fetch('/hey', { baseURL: '/api', method: 'put' })

  // a base Nuxt cannot read says nothing about the route, so nothing is rejected
  expectTypeOf(await $fetch('/hello', { baseURL: runtimeBase })).toEqualTypeOf<unknown>()
  expectTypeOf(await $fetch('/users', { baseURL: 'https://api.example.com' })).toEqualTypeOf<unknown>()

  // an instance carries its own base, and a base passed at the call site wins
  const api = $fetch.create({ baseURL: '/api' })
  expectTypeOf(await api('/hello')).toEqualTypeOf<string>()
  expectTypeOf(await api('/1/posts/2', { baseURL: '/api/users' })).toEqualTypeOf<{ userId: string, postId: string }>()
  // @ts-expect-error no GET route matches '/api/api/hello'
  await api('/api/hello')

  const useApiFetch = createUseFetch({ baseURL: '/api' })
  expectTypeOf(useApiFetch('/hello').data.value).toEqualTypeOf<string | undefined>()
  expectTypeOf(useApiFetch('/hello', { transform: v => v.length }).data.value).toEqualTypeOf<number | undefined>()
  // @ts-expect-error no GET route matches '/api/helo'
  useApiFetch('/helo')
}

/** A call that names its response type accepts any `baseURL`. */
export async function namedResponseBaseURLProbe<T extends { id: number }> () {
  expectTypeOf(await $fetch<{ id: number }>('/users', { baseURL: runtimeBase })).toEqualTypeOf<{ id: number }>()
  expectTypeOf(await $fetch<{ id: number }>('/users', { baseURL: '/api' })).toEqualTypeOf<{ id: number }>()
  expectTypeOf(useFetch<{ id: number }>('/users', { baseURL: runtimeBase }).data.value).toEqualTypeOf<{ id: number } | undefined>()
  expectTypeOf(useLazyFetch<{ id: number }>('/users', { baseURL: () => runtimeBase }).data.value).toEqualTypeOf<{ id: number } | undefined>()
  expectTypeOf(useFetch<T>('/users', { baseURL: runtimeBase }).data.value?.id).toEqualTypeOf<number | undefined>()

  const api = $fetch.create({ baseURL: '/api' })
  expectTypeOf(await api<{ id: number }>('/users', { baseURL: runtimeBase })).toEqualTypeOf<{ id: number }>()
  expectTypeOf(await $fetch.create<{ id: number }>({ baseURL: runtimeBase })('/users')).toEqualTypeOf<{ id: number }>()
  expectTypeOf(createUseFetch<{ id: number }>({ baseURL: runtimeBase })('/users').data.value).toEqualTypeOf<{ id: number } | undefined>()

  // a response type taken from context leaves the request inferred, so it is still validated
  // @ts-expect-error no GET route matches '/api/helo'
  const contextual: string = await $fetch('/api/helo')
  return contextual
}

/** A route that validates a query and headers describes both at the call site. */
export async function validatedRequestProbe () {
  const searched = await $fetch('/api/searched', { query: { q: 'nuxt', page: '1' }, headers: { 'x-api-key': 'secret' } })
  expectTypeOf(searched).toEqualTypeOf<{ results: string[] }>()

  // the route validates neither as required, so both may be omitted
  expectTypeOf(await $fetch('/api/searched')).toEqualTypeOf<{ results: string[] }>()

  // @ts-expect-error `q` is validated as a string
  await $fetch('/api/searched', { query: { q: 1, page: '1' } })
  // @ts-expect-error `nope` is not part of the validated query
  await $fetch('/api/searched', { query: { q: 'nuxt', page: '1', nope: 'x' } })

  // @ts-expect-error `x-api-ke` is not part of the validated headers
  await $fetch('/api/searched', { headers: { 'x-api-ke': 'secret' } })

  // a route that validates nothing keeps ofetch's own query and header types
  await $fetch('/api/hello', { query: { anything: 1 }, headers: { 'x-anything': 'yes' } })

  // useFetch describes them the same way
  const { data } = useFetch('/api/searched', { query: { q: 'nuxt', page: '1' }, headers: { 'x-api-key': 'secret' } })
  expectTypeOf(data.value).toEqualTypeOf<{ results: string[] } | undefined>()
  // @ts-expect-error `page` is validated as a string
  useFetch('/api/searched', { query: { q: 'nuxt', page: 1 } })
  // @ts-expect-error `x-api-ke` is not part of the validated headers
  useFetch('/api/searched', { headers: { 'x-api-ke': 'secret' } })
}

interface SearchResponse { data?: { organization?: { team?: { members: { nodes: Array<{ login: string }> } } } } }

/** A call that names its response type, or a wrapper that does, accepts any method. */
export async function namedResponseMethodProbe<T> (url: string, body: Record<string, unknown>) {
  await $fetch<T>(url, { method: 'POST', body })
  await $fetch.raw<T>(url, { method: 'POST', body })
  expectTypeOf(await $fetch<unknown>('https://example.com', { method: 'PUT' })).toEqualTypeOf<unknown>()
  expectTypeOf(await $fetch<SearchResponse>('https://api.github.com/graphql', { method: 'POST', headers: { Authorization: 'x' }, body: { query: 'q' } })).toEqualTypeOf<SearchResponse>()

  // a call that infers its request is still resolved against GET
  // @ts-expect-error no GET route matches '/api/validated'
  await $fetch('/api/validated')
  expectTypeOf(await $fetch('/api/validated', { method: 'POST', body: { title: 'a', count: 1 } })).toEqualTypeOf<{ created: boolean }>()
}

/** A URL the app does not serve is fetched with options typed for any request. */
export async function externalFetchProbe<T> (url: string, options: FetchOptions = {}) {
  const post: FetchOptions = { method: 'POST', body: { a: 1 }, query: { a: 1 }, headers: { a: 'b' } }
  await $fetch(new Request('https://example.com'))
  await $fetch.raw(new Request('https://example.com'))
  await $fetch<T>(url, post)
  return await $fetch<T>(url, options)
}

type ExternalUseFetch = <Raw, Result, Default = undefined>(
  request: MaybeRefOrGetter<string>,
  options: UseFetchOptions<Raw, Result, never[], Default, string, AnyServerRouteMethod> & {
    transform: NonNullable<UseFetchOptions<Raw, Result>['transform']>
  },
) => AsyncData<Result | Default, NuxtError | undefined>

export const useExternalWithFactory: ExternalUseFetch = createUseFetch(() => ({ baseURL: 'https://example.com' }))
export const useExternalWithDefaults: ExternalUseFetch = createUseFetch({ baseURL: 'https://example.com' })

export async function ofetchOptionsProbe<T> (url: string, options: OFetchOptions) {
  // @ts-expect-error ofetch's `FetchOptions` types `method` as a plain `string`
  return await $fetch<T>(url, options)
}

const api = $fetch.create({ headers: { 'x-client': 'app' } })

/** An instance created from `$fetch` is typed by the routes it is called with. */
export async function createdFetchProbe () {
  expectTypeOf(await api('/api/hello')).toEqualTypeOf<string>()
  expectTypeOf(await api('/api/validated', { method: 'POST', body: { title: 'a', count: 1 } })).toEqualTypeOf<{ created: boolean }>()
  // @ts-expect-error the route validates a body, so it cannot be omitted
  await api('/api/validated', { method: 'POST' })
  // @ts-expect-error `count` is not a string
  await api('/api/validated', { method: 'POST', body: { title: 'a', count: '1' } })
  // @ts-expect-error no GET route matches '/api/helo'
  await api('/api/helo')
}

/** Checking the type a route resolves to against the contextual type */
export async function contextualResponseProbe () {
  const box = {} as { value: number }
  // @ts-expect-error `/api/hello` resolves to `string`, not number
  box.value = await $fetch('/api/hello')

  // @ts-expect-error `/api/hello` resolves to `string`, not number
  const declared: number = await $fetch('/api/hello')

  async function returnedWrong (): Promise<number> {
    // @ts-expect-error `/api/hello` resolves to `string`, not number
    return await $fetch('/api/hello')
  }
  async function returnedRawWrong (): Promise<{ _data?: number }> {
    // @ts-expect-error `/api/hello` resolves to `string`
    return await $fetch.raw('/api/hello')
  }
  async function returnedMatching (): Promise<string> {
    return await $fetch('/api/hello')
  }

  function wrapped (): Promise<number> {
    const wrapper = <R>(fn: () => Promise<R>): Promise<R> => fn()
    // @ts-expect-error `/api/hello` resolves to `string`, not number
    return wrapper(() => $fetch('/api/hello'))
  }

  async function namedTypeStillOverrides (): Promise<number> {
    return await $fetch<number>('/api/hello')
  }
  expectTypeOf(await $fetch<number>('/api/hello')).toEqualTypeOf<number>()

  // a URL no route matches resolves to `unknown`
  // @ts-expect-error `unknown` is not assignable to `SearchResponse`
  const external: SearchResponse = await $fetch('https://api.github.com/graphql')
  const externalNamed: SearchResponse = await $fetch<SearchResponse>('https://api.github.com/graphql')

  return { declared, returnedWrong, returnedRawWrong, returnedMatching, wrapped, namedTypeStillOverrides, external, externalNamed }
}
