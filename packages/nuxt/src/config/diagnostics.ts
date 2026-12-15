import { createConsoleReporter, defineDiagnostics } from 'nostics'
import type { ConsoleMethod, DiagnosticReporter } from 'nostics'

/**
 * B5xxx (configuration)
 * Diagnostics raised while resolving `nuxt.config` into `nuxt.options`. Codes continue the
 * configuration range defined in `@nuxt/kit`, which `nuxt/config` does not import so that loading
 * a `nuxt.config` stays cheap.
 */
// TODO: bump the `4.x` path segment to `5.x` when the v5 docs go live.
const docsBase = (code: string): string =>
  `https://nuxt.com/docs/4.x/errors/${code.replace('NUXT_', '').toLowerCase()}`

const consoleReporter = /* #__PURE__ */ createConsoleReporter()

const reporter: DiagnosticReporter<{ method?: ConsoleMethod }> = (diagnostic, options) => {
  consoleReporter(diagnostic, options)
  Object.defineProperty(diagnostic, Symbol.for('nuxt.diagnostic.reported'), { value: true })
}

export const optionsDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters: [reporter] as const,
  codes: {
    NUXT_B5012: {
      why: (p: { value: string }) => `Invalid \`logLevel\` option: \`${p.value}\`.`,
      fix: 'Use one of `silent`, `info`, or `verbose`.',
      docs: false,
    },
    NUXT_B5013: {
      why: '`unhead.legacy` is ignored when `future.compatibilityVersion` >= 5.',
      fix: 'Remove deprecated head patterns (`hid`, `vmid`, `children`, `body: true`, `renderPriority`) and resolve promise values before passing them to `useHead`.',
      docs: false,
    },
    NUXT_B5014: {
      why: 'Directly configuring the `vite.publicDir` option is not supported.',
      fix: 'Set `dir.public` instead. You can read more in `https://nuxt.com/docs/4.x/api/nuxt-config#public`.',
      docs: false,
    },
    NUXT_B5015: {
      why: (p: { preset: string }) => `Unknown PostCSS order preset: \`${p.preset}\`.`,
      fix: 'Use a known preset name, or pass a function to `postcss.order`.',
      docs: false,
    },
    NUXT_B5020: {
      why: (p: { status: string }) => `\`experimental.prerenderErrorPages\` was passed \`${p.status}\`, which is not a client or server error status code.`,
      fix: 'Pass whole status codes between 400 and 599, such as `[404, 500]`. `/200.html` and `/index.html` are SPA fallbacks and cannot be generated as error pages.',
      docs: false,
    },
    NUXT_B5039: {
      why: '`experimental.nitroViteEnvironment` is not supported in Nuxt 4, so it has been disabled. The server is built with Nitro\'s own bundler.',
      fix: 'Remove `experimental.nitroViteEnvironment` from your `nuxt.config`.',
      docs: false,
    },
    NUXT_B5041: {
      why: (p: { path: string, value: string, expected: string }) => `\`${p.path}\` was set to ${p.value}, but it has to be ${p.expected}. The default value is used instead.`,
      fix: 'Change the value in your `nuxt.config`, or in the layer or module that sets it.',
      docs: false,
    },
    NUXT_B5042: {
      why: (p: { option: string }) => `\`${p.option}\` is set in both \`prerender\` and \`nitro.prerender\`. The two lists are combined.`,
      fix: (p: { option: string }) => `Move the entries from \`nitro.${p.option}\` into \`${p.option}\`, which every server builder reads.`,
      docs: false,
    },
    NUXT_B5050: {
      why: (p: { option: string }) => `\`${p.option}: false\` is deprecated. Unless \`typescript.tsConfig\` sets \`moduleResolution\` itself, it makes Nuxt generate \`moduleResolution: "Node"\`, which TypeScript 6 deprecates and TypeScript 7 removes.`,
      fix: (p: { option: string }) => `Remove \`${p.option}\` from your \`nuxt.config\` to use \`Bundler\` resolution, which Nuxt 6 will always use. If \`typescript.tsConfig\` sets \`moduleResolution\` to \`"node"\` or \`"node10"\`, remove that too. See \`https://nuxt.com/docs/5.x/getting-started/upgrade#futuretypescriptbundlerresolution-is-deprecated\`.`,
      docs: false,
    },
  },
})
