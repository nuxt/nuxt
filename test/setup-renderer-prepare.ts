import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { buildNuxt, loadNuxt, logger } from '@nuxt/kit'

/**
 * The build directory renderer fixtures are built into. It is kept apart from `.nuxt`, which
 * `nuxt prepare` clears whenever another test run prepares the fixtures.
 */
export const rendererBuildDir = '.nuxt-renderer'

/** Build a fixture that a renderer test or benchmark renders from. */
export async function buildRendererFixture (rootDir: string): Promise<void> {
  // the test resolves the build artifacts through fixed aliases, so pin the build directory
  const buildDir = join(rootDir, rendererBuildDir)
  const nuxt = await loadNuxt({
    cwd: rootDir,
    ready: true,
    overrides: {
      ssr: true,
      buildDir,
      typesDir: buildDir,
      vite: {
        build: {
          rolldownOptions: {
            onLog (level, log, defaultHandler) {
              if (level === 'warn') {
                if (log.code === 'INEFFECTIVE_DYNAMIC_IMPORT' && /packages[\\/]nuxt[\\/]src[\\/]app[\\/]composables[\\/]head\.ts/.test(log.message)) {
                  return
                }
                throw new Error(`Unexpected warning while building the renderer fixture: ${log.message}`)
              }
              defaultHandler(level, log)
            },
          },
        },
      },
    },
  })
  try {
    await buildNuxt(nuxt)
  } finally {
    try {
      await nuxt.close()
    } finally {
      // the build leaves stdout wrapped by consola, which swallows the reporter's output
      logger.restoreAll()
    }
  }
}

/** Build the fixture the standalone renderer test renders from. */
export default function setup (): Promise<void> {
  return buildRendererFixture(fileURLToPath(new URL('./fixtures/standalone-renderer', import.meta.url)))
}
