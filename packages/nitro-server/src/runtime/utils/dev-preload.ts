import type { EvaluatedModules } from 'vite/module-runner'

type ViteEnvs = Record<string, { runner?: { evaluatedModules?: EvaluatedModules } } | undefined>

// only imported by the `ssr` environment of the Vite dev server
preloadApp().catch(forgetFailedModules)

/** Load the app while the rest of the server starts, so that the first render does not wait for it. */
async function preloadApp () {
  const { NUXT_NO_SSR } = await import('nuxt/internal/renderer-config')
  if (!NUXT_NO_SSR) {
    await import('#app/entry')
  }
}

/**
 * The module runner keeps the rejection of a failed module, and only drops it when a file it has
 * evaluated changes. A file that did not compile was never evaluated, so fixing it is not enough.
 */
function forgetFailedModules () {
  const modules = (globalThis as { __nitro_vite_envs__?: ViteEnvs }).__nitro_vite_envs__?.ssr?.runner?.evaluatedModules
  for (const module of modules?.idToModuleMap.values() ?? []) {
    const { promise } = module
    promise?.catch(() => {
      if (module.promise === promise) { modules!.invalidateModule(module) }
    })
  }
}
