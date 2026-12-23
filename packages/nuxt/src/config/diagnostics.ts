import { createConsoleReporter, defineDiagnostics } from 'nostics'
import type { ConsoleMethod, DiagnosticReporter } from 'nostics'

/**
 * B5xxx (configuration)
 * Diagnostics raised while resolving `nuxt.config` into `nuxt.options`. Codes continue the
 * configuration range defined in `@nuxt/kit`, which `nuxt/config` does not import so that loading
 * a `nuxt.config` stays cheap.
 */
const docsBase = (code: string): string =>
  `https://nuxt.com/docs/5.x/errors/${code.replace('NUXT_', '').toLowerCase()}`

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
      fix: 'Set `dir.public` instead. You can read more in `https://nuxt.com/docs/5.x/api/nuxt-config#public`.',
      docs: false,
    },
    NUXT_B5015: {
      why: (p: { preset: string }) => `Unknown PostCSS order preset: \`${p.preset}\`.`,
      fix: 'Use a known preset name, or pass a function to `postcss.order`.',
      docs: false,
    },
    NUXT_B5016: {
      why: '`experimental.parseErrorData` is ignored. `error.data` is no longer stringified on its way to the error page, so there is nothing to opt out of.',
      fix: 'Remove the option, and drop any `JSON.parse(error.data)` from your error page.',
      docs: false,
    },
    NUXT_B5020: {
      why: (p: { status: string }) => `\`experimental.prerenderErrorPages\` was passed \`${p.status}\`, which is not a client or server error status code.`,
      fix: 'Pass whole status codes between 400 and 599, such as `[404, 500]`. `/200.html` and `/index.html` are SPA fallbacks and cannot be generated as error pages.',
      docs: false,
    },
    NUXT_B5027: {
      why: '`experimental.nitroViteEnvironment` is only compatible with `@nuxt/vite-builder`, so it has been disabled.',
      fix: 'Set `builder: "vite"` in your `nuxt.config`, or remove the option.',
      docs: false,
    },
    NUXT_B5029: {
      why: (p: { value: string }) => `\`future.compatibilityVersion\` was set to \`${p.value}\`, but this version of Nuxt only supports \`5\`.`,
      fix: 'Remove `future.compatibilityVersion` from your `nuxt.config` (or the layer that sets it). To keep Nuxt 4 behaviour, stay on Nuxt 4.',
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
    NUXT_B5044: {
      why: '`experimental.nitroViteEnvironment` can no longer be disabled, so `false` is ignored. With `@nuxt/vite-builder` and the default server builder, the server is always built and served through the Nitro Vite environment.',
      fix: 'Remove `experimental.nitroViteEnvironment` from your `nuxt.config`. See `https://nuxt.com/docs/5.x/getting-started/upgrade#removed-configuration-options`.',
      docs: false,
    },
    NUXT_B5050: {
      why: (p: { option: string }) => `\`${p.option}: false\` is deprecated. Unless \`typescript.tsConfig\` sets \`moduleResolution\` itself, it makes Nuxt generate \`moduleResolution: "Node"\`, which TypeScript 6 deprecates and TypeScript 7 removes.`,
      fix: (p: { option: string }) => `Remove \`${p.option}\` from your \`nuxt.config\` to use \`Bundler\` resolution, which Nuxt 6 will always use. If \`typescript.tsConfig\` sets \`moduleResolution\` to \`"node"\` or \`"node10"\`, remove that too. See \`https://nuxt.com/docs/5.x/getting-started/upgrade#futuretypescriptbundlerresolution-is-deprecated\`.`,
      docs: false,
    },
    NUXT_B5051: {
      why: '`experimental.asyncContext` is deprecated, as native async context is now stable under `features.asyncContext`.',
      fix: 'Move the option to `features.asyncContext` in your `nuxt.config`. See `https://nuxt.com/docs/5.x/getting-started/upgrade#experimentalasynccontext-moved-to-featuresasynccontext`.',
      docs: false,
    },
    NUXT_B5052: {
      why: (p: { value: string }) => `\`experimental.componentIslands\` was set to \`${p.value}\`, but legacy (v1) component islands were removed in Nuxt 5.`,
      fix: 'Set `experimental.componentIslands` to `\'auto\'` (the default), `true` or `{ remoteIsland: true }` instead, and migrate your server components and islands as described in `https://nuxt.com/docs/5.x/getting-started/upgrade#component-islands-v2`.',
      docs: false,
    },
    NUXT_B5053: {
      why: (p: { option: string }) => `\`experimental.componentIslands\` uses \`${p.option}\`, which is no longer needed. Nuxt 5 has a single component islands implementation, where \`v-load-client\` works without \`selectiveClient\`.`,
      fix: 'Remove it from your `nuxt.config`, or replace `\'v2\'` with `true` to keep component islands enabled. See `https://nuxt.com/docs/5.x/getting-started/upgrade#component-islands-v2`.',
      docs: false,
    },
  },
})
