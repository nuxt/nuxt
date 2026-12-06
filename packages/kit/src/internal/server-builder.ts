import type { Nuxt, NuxtServerBuilderMeta } from '@nuxt/schema'

/**
 * The version of the server builder contract this version of Nuxt supports. Compared with the
 * `contract` a server builder declares in its `meta`.
 *
 * @internal
 */
export const SERVER_BUILDER_CONTRACT = 1

/** @internal */
export type ResolvedServerBuilderMeta = Omit<NuxtServerBuilderMeta, 'contract'>

/**
 * The `meta` a server builder declares, with the defaults for a builder that declares none.
 *
 * @internal
 */
export function resolveServerBuilderMeta (meta: Partial<NuxtServerBuilderMeta> | undefined): ResolvedServerBuilderMeta {
  return {
    serverApis: meta?.serverApis ?? ['nuxt'],
    engine: meta?.engine,
    serverBuild: meta?.serverBuild ?? 'separate',
  }
}

/**
 * The `meta` of the server builder the host loaded before installing modules, or `undefined`
 * on a host that does not load it early.
 *
 * @internal
 */
export function getServerBuilderMeta (nuxt: Nuxt | undefined): ResolvedServerBuilderMeta | undefined {
  const builder = nuxt?._serverBuilder
  return builder ? resolveServerBuilderMeta(builder.meta) : undefined
}

/**
 * The Nitro major a server builder runs on, or `undefined` when it does not run on Nitro.
 *
 * @internal
 */
export function getNitroMajor (meta: ResolvedServerBuilderMeta): number | undefined {
  return meta.engine?.name === 'nitro' ? meta.engine.major : undefined
}
