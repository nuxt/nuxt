import type { Nuxt, NuxtServerBuilderMeta } from '@nuxt/schema'
import type { Nitro } from 'nitro/types'

// Re-export a type from the augment module rather than a bare `import './augments.ts'`
// side-effect import to work around bug in oxc's dts emitter which drops side-effect-only imports
export type { NuxtTracingChannelOptions } from './augments.ts'

export const meta: NuxtServerBuilderMeta = {
  contract: 1,
  serverApis: ['nitro3', 'nuxt', 'nitro2'],
  engine: { name: 'nitro', major: 3 },
  serverBuild: 'either',
}

let bundleModule: Promise<typeof import('./bundle.ts')> | undefined

export function preload (): Promise<unknown> {
  return bundleModule ??= import('./bundle.ts')
}

export async function bundle (nuxt: Nuxt & { _nitro?: Nitro }): Promise<void> {
  const { bundle: runBundle } = await (bundleModule ??= import('./bundle.ts'))
  return runBundle(nuxt)
}
