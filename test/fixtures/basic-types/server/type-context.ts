import { expectTypeOf } from 'vitest'
import type { H3Event } from 'h3'
import type { NuxtRequestEvent, RequestEvent, RequestEventContext } from 'nuxt/server'
import { defineEventHandler, getQuery, getRequestURL, getRouteRules } from 'nuxt/server'
import type { foo as fooFromRoot } from '~~/shared/other'
import type { foo as fooFromRootAt } from '@@/shared/other'
import type { IsEqual } from '~/utils/type-utils'
import type { IsEqual as IsEqualAt } from '@/utils/type-utils'

expectTypeOf<typeof fooFromRoot>().toEqualTypeOf<'bar'>()
expectTypeOf<typeof fooFromRootAt>().toEqualTypeOf<'bar'>()
expectTypeOf<IsEqual<1, 1>>().toEqualTypeOf<true>()
expectTypeOf<IsEqualAt<1, 2>>().toEqualTypeOf<false>()

// @ts-expect-error Fromage is 'cheese'
const _fake: Fromage = 'babybel'

const _fromage: Fromage = 'cheese'

const appConfig = useAppConfig()
expectTypeOf(appConfig.fromNuxtConfig).toEqualTypeOf<boolean>()
expectTypeOf(appConfig.userConfig).toEqualTypeOf<123 | 456 | undefined>()
expectTypeOf(appConfig.schemaConfig).toEqualTypeOf<123 | 456>()
expectTypeOf(appConfig.fromLayer).toEqualTypeOf<unknown>()

expectTypeOf(import.meta.dev).toEqualTypeOf<boolean>()
expectTypeOf(import.meta.test).toEqualTypeOf<boolean>()

// the event this server runtime contributes
expectTypeOf<NuxtRequestEvent>().toEqualTypeOf<H3Event>()

const portableHandler = defineEventHandler((event) => {
  expectTypeOf(event).toEqualTypeOf<RequestEvent>()
  expectTypeOf(getRequestURL(event)).toEqualTypeOf<URL>()
  expectTypeOf(getRouteRules(event)).toExtend<{ ssr?: boolean }>()

  expectTypeOf(event.req).toEqualTypeOf<Request>()
  expectTypeOf(event.url).toEqualTypeOf<URL>()
  expectTypeOf(event.res.headers).toEqualTypeOf<Headers>()
  expectTypeOf(event.context).toEqualTypeOf<RequestEventContext>()

  expectTypeOf(event.context.params?.id).toEqualTypeOf<string | undefined>()

  // @ts-expect-error `node` is not part of the portable event
  void event.node
  // @ts-expect-error `path` is not part of the portable event
  void event.path

  return { greeting: 'hello' }
})

expectTypeOf(portableHandler).returns.toEqualTypeOf<{ greeting: string }>()

// the read helpers only require the part of the event they read, so an event whose
// runtime has not parsed the URL up front is accepted
const bareRequest = { req: new Request('https://nuxt.com/api?a=1') }
expectTypeOf(getRequestURL(bareRequest)).toEqualTypeOf<URL>()
expectTypeOf(getQuery(bareRequest)).toEqualTypeOf<Record<string, string | string[]>>()
