import process from 'node:process'
import { join } from 'pathe'
import { pathToFileURL } from 'node:url'

// nitro's own env application, imported by path because its package does not export the module
const { applyEnv } = await import(pathToFileURL(join(process.cwd(), 'node_modules/nitropack/dist/runtime/internal/utils.env.mjs')).href) as {
  applyEnv: (obj: Record<string, any>, options: { prefix: string, altPrefix: string, envExpansion?: boolean }) => Record<string, any>
}

function resolved (): Record<string, any> {
  const inline: Record<string, any> = process.env.RUNTIME_CONFIG ? JSON.parse(process.env.RUNTIME_CONFIG) : {}
  return applyEnv(structuredClone(inline), {
    prefix: 'NITRO_',
    altPrefix: inline.nitro?.envPrefix ?? process.env.NITRO_ENV_PREFIX ?? '_',
    envExpansion: inline.nitro?.envExpansion ?? process.env.NITRO_ENV_EXPANSION ?? false,
  })
}

export function useRuntimeConfig (event?: { context: any }): Record<string, any> {
  if (!event) {
    return Object.freeze(resolved())
  }
  event.context.nitro ||= {}
  return event.context.nitro.runtimeConfig ??= resolved()
}

export function useAppConfig (event?: { context: any }): Record<string, any> {
  if (!event) {
    return { fromAppConfig: true }
  }
  event.context.nitro ||= {}
  return event.context.nitro.appConfig ??= { fromAppConfig: true }
}

export default new Proxy(Object.create(null), {
  get: (_, prop: string) => useRuntimeConfig()[prop],
})
