import { defineDiagnostics } from 'nostics'
import { diagnosticReporters, docsBase } from '@nuxt/kit/internal'

/**
 * B9xxx
 * Nitro server build-time diagnostics.
 */
export const nitroBuildDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters: diagnosticReporters,
  codes: {
    NUXT_B9006: {
      why: (p: { file: string, count: number, names: string }) => `\`${p.file}\` uses ${p.names} without importing ${p.count === 1 ? 'it' : 'them'}. Files in subdirectories of \`server/utils/\` are not auto-imported.`,
      fix: 'Import each one explicitly, re-export it from a file directly in `server/utils/`, or enable `nitroLegacy.imports` (included in `nitroLegacy: true`) to scan subdirectories of `server/utils/` as Nitro v2 did.',
      docs: false,
    },
    NUXT_B9007: {
      why: (p: { count: number, files: string }) => `${p.count} server file${p.count === 1 ? '' : 's'} use${p.count === 1 ? 's' : ''} Nitro or h3 utilities without importing them, and server auto-imports of these are off by default in Nuxt 5:\n  - ${p.files}`,
      fix: (p: { imports: string }) => `Import them explicitly: ${p.imports}. To keep auto-importing them, enable \`experimental.nitroAutoImports\`, or \`nitroLegacy: true\` to also keep the rest of your Nitro v2 server code running while you migrate.`,
      docs: false,
    },
    NUXT_B9019: {
      why: (p: { file: string, count: number, names: string }) => `\`${p.file}\` uses ${p.names} without importing ${p.count === 1 ? 'it' : 'them'}. ${p.count === 1 ? 'It is a Nitro v2 auto-import' : 'They are Nitro v2 auto-imports'} with no Nitro v3 equivalent, only provided while \`nitroLegacy.imports\` is enabled, so the server throws a \`ReferenceError\` when it calls ${p.count === 1 ? 'it' : 'them'}.`,
      fix: (p: { hints: string }) => `${p.hints ? p.hints + ' ' : ''}To keep the Nitro v2 behaviour while you migrate, enable \`nitroLegacy.imports\` (included in \`nitroLegacy: true\`).`,
      docs: false,
    },
    NUXT_B9008: {
      why: (p: { builder: string }) => `The Nitro \`${p.builder}\` builder was requested, but with \`experimental.nitroViteEnvironment\` the server is built by Vite, so it is ignored.`,
      fix: 'Remove `nitro.builder` (or `NITRO_BUILDER`).',
      docs: false,
    },
    NUXT_B9011: {
      why: (p: { count: number, files: string }) => `${p.count} server file${p.count === 1 ? '' : 's'} call${p.count === 1 ? 's' : ''} \`$fetch\` without importing it, and Nitro v3 does not provide a global \`$fetch\` to server code, so a request that renders no page can fail with \`$fetch is not defined\`:\n  - ${p.files}`,
      fix: 'Call routes of your app with `serverFetch(event, path)` from `nuxt/server`, and other URLs with `fetch`, or add `import { $fetch } from \'ofetch\'`.',
      docs: false,
    },
    NUXT_B9012: {
      why: (p: { id: string }) => `Nitro does not provide \`${p.id}\` in the form Nuxt reads the runtime config from. This version of Nitro is not supported by this version of Nuxt.`,
      fix: 'Install the version of `nitro` that `@nuxt/nitro-server` depends on, or upgrade Nuxt.',
      docs: false,
    },
    NUXT_B9014: {
      why: (p: { count: number, files: string }) => `${p.count} server file${p.count === 1 ? ' has a suffix in its name' : 's have a suffix in their names'} that Nitro v3 rejects unless it is listed in \`scanSuffixes\`, so Nitro fails the build, or ignores ${p.count === 1 ? 'the file' : 'them'} in development:\n  - ${p.files}`,
      fix: (p: { suffixes: string }) => `Rename the files, or add ${p.suffixes} to \`nitro.scanSuffixes\` in your \`nuxt.config\` to keep the names.`,
      docs: false,
    },
    NUXT_B9017: {
      why: (p: { keys: string }) => `\`nitro.options.routeRules\` was replaced after Nitro was initialised, and the new object leaves out built-in route rules, so the server no longer applies them: ${p.keys}.`,
      fix: 'Keep the existing rules when replacing `nitro.options.routeRules`, for example `nitro.options.routeRules = { ...nitro.options.routeRules, ...rules }`, or add the rules to the existing object. If your code does not replace `nitro.options.routeRules`, a module does: report it to the module author.',
      docs: false,
    },
    NUXT_B9018: {
      why: (p: { count: number, files: string }) => `Nuxt does not load files in \`server/modules/\` as Nitro modules, so ${p.count === 1 ? 'this file was' : `these ${p.count} files were`} skipped:\n  - ${p.files}`,
      fix: 'Move the logic into a Nuxt module in `modules/`, which can reach Nitro with `useNitro()` or the `nitro:config` hook. To keep loading a file as a Nitro module, list it in `nitro.modules` in your `nuxt.config`, for example `nitro: { modules: [\'./server/modules/my-module\'] }`.',
      docs: false,
    },
  },
})
