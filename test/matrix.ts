import { defu } from 'defu'
import type { NuxtConfig } from 'nuxt/schema'

export const builder = (process.env.TEST_BUILDER as 'webpack' | 'rsbuild' | 'rspack' | 'vite') || 'vite'

export const isWebpack = builder === 'webpack' || builder === 'rspack' || builder === 'rsbuild'

export const isDev = process.env.TEST_ENV === 'dev'
export const isBuilt = !isDev

export const isTestingAppManifest = process.env.TEST_MANIFEST !== 'manifest-off'

export const asyncContext = process.env.TEST_CONTEXT === 'async'

/** Whether to opt out of the renderer rendering the error page itself, which v5 does by default. */
export const legacyErrorRendering = process.env.TEST_ERROR_RENDERING === 'legacy-errors'

export const typescriptBundlerResolution = process.env.MODULE_RESOLUTION !== 'node'

/** Whether to resolve template components with the build transform rather than in the template compiler. */
export const legacyComponentResolution = process.env.TEST_COMPONENT_RESOLUTION === 'legacy'

/** The nitro major to build the fixtures with, where a run pins one. */
export const nitroMajor = process.env.TEST_NITRO_MAJOR ? Number(process.env.TEST_NITRO_MAJOR) : undefined

/** Whether the fixtures are built with `@nuxt/nitropack-server` (nitropack v2) rather than nitro v3. */
export const isNitropack = nitroMajor === 2

/** Selects the server builder of the current run, for a build that does not go through {@link withMatrix}. */
export const serverBuilderConfig: NuxtConfig = isNitropack ? { server: { builder: '@nuxt/nitropack-server' } } : {}

/** Whether the fixture runs on the classic router rather than the experimental one, which has no `addRoute()`. */
export const classicRouter = process.env.TEST_ROUTER === 'classic'

/**
 * Suffix identifying the current matrix combination.
 */
export const projectSuffix = [
  process.env.TEST_BUILDER,
  process.env.TEST_ENV,
  process.env.TEST_CONTEXT,
  process.env.TEST_MANIFEST,
  process.env.TEST_ERROR_RENDERING,
  process.env.TEST_COMPONENT_RESOLUTION,
  process.env.TEST_NITRO_MAJOR && `nitro${process.env.TEST_NITRO_MAJOR}`,
  process.env.TEST_ROUTER,
].filter(Boolean).join('-') || 'default'

const isMatrixRun = !!process.env.TEST_BUILDER
const isDefaultCombo = !asyncContext && isTestingAppManifest && !legacyErrorRendering && !legacyComponentResolution
const isCanonicalCombo = builder === 'vite' && isDefaultCombo

/**
 * True in exactly one fixture-matrix project (vite/built/default/manifest-on), and always true
 * outside the matrix. Guard suites that do not depend on any matrix axis with
 * `describe.skipIf(!runsOnceInMatrix)` so they run a single time instead of once per project.
 *
 * None of the `runsOnce*` guards hold in the projects re-running suites with a legacy option, so a
 * suite asserting on one of those options opts in with `|| legacyErrorRendering`.
 */
export const runsOnceInMatrix = !isMatrixRun || (isCanonicalCombo && isBuilt)

/**
 * Like `runsOnceInMatrix` but keeps the dev/built axis: true in exactly one dev project and one
 * built project.
 */
export const runsOncePerEnvInMatrix = !isMatrixRun || isCanonicalCombo

/**
 * Like `runsOnceInMatrix` but keeps the builder axis: true in exactly one built project per
 * builder. Use for builder-sensitive suites that do not depend on other matrix axes.
 */
export const runsOncePerBuilderInMatrix = !isMatrixRun || (isBuilt && isDefaultCombo)

/**
 * True in one dev and one built project per builder, for behaviour that depends on the compiled
 * app. The webpack-based builders only have a dev project with async context.
 */
export const runsOncePerBuildInMatrix = !isMatrixRun || (!legacyErrorRendering && !legacyComponentResolution && isTestingAppManifest && (!asyncContext || (isWebpack && isDev)))

export const isNuxtPrepare = process.argv.slice(2).includes('prepare')

export function withMatrix (config: NuxtConfig) {
  return defu(config, {
    ...serverBuilderConfig,
    builder,
    devtools: { enabled: false },
    future: {
      typescriptBundlerResolution,
    },
    experimental: {
      asyncContext,
      appManifest: isTestingAppManifest,
      ...legacyErrorRendering ? { inlineErrorRendering: false } : {},
      ...legacyComponentResolution ? { compilerComponentResolution: false } : {},
    },
    compatibilityDate: 'latest',
  })
}
