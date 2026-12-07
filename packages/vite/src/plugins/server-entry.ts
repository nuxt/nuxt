import { resolve } from 'pathe'
import { pathToFileURL } from 'node:url'
import { setBuildOutput } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import type { Plugin } from 'vite'
import { bundlerDiagnostics, useServerBuild } from '@nuxt/kit/internal'

export function ServerEntryPlugin (nuxt: Nuxt, entry: string): Plugin {
  const serverEntryFile = resolve(nuxt.options.buildDir, 'dist/server/server.mjs')
  const appEntryFile = pathToFileURL(entry).href

  const serverBuild = useServerBuild(nuxt)
  if (serverBuild.buildsSeparately && nuxt.options.dev) {
    bundlerDiagnostics.NUXT_B7043({ builder: serverBuild.label ?? serverBuild.name })
  }

  const serverEntryCode = !serverBuild.buildsSeparately
    ? `export { default } from ${JSON.stringify(appEntryFile)}`
    : `export { default } from ${JSON.stringify(pathToFileURL(serverEntryFile).href)}`
  setBuildOutput('serverEntry', () => serverEntryCode, nuxt)

  return {
    name: 'nuxt:server-entry',
    applyToEnvironment: env => env.name === 'ssr',
  }
}
