import type { TestContext } from '@nuxt/test-utils/e2e'

/**
 * Close the Nuxt instance of the test process, so the dev server is the only one to watch the
 * fixture. Afterwards `useTestContext().nuxt` only holds the resolved options.
 *
 * TODO: remove when `@nuxt/test-utils` does not build a dev fixture in the test process.
 * It builds one and then starts the dev server with the same `buildDir`, so each edit makes both
 * write the same files and the dev server can load output the other one is still writing.
 */
export async function closeInProcessNuxt (ctx: TestContext): Promise<void> {
  if (ctx.options.dev) {
    await ctx.nuxt?.close()
  }
}
