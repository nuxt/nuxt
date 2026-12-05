import { defineDiagnostics } from 'nostics'
import { diagnosticReporters, docsBase } from '@nuxt/kit/internal'

/**
 * B9xxx
 * Nitro v2 compatibility build-time diagnostics, sharing the range with the Nitro server build.
 */
export const nitroCompatBuildDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters: diagnosticReporters,
  codes: {
    NUXT_B9001: {
      why: (p: { keys: string }) => `The following \`nitro\` config options are no longer supported by Nitro v3 and were ignored: ${p.keys}.`,
      fix: (p: { replacements: string }) => `Remove them from your \`nitro\` configuration.${p.replacements ? ` Settings with a replacement can be moved: ${p.replacements}` : ''}`,
      docs: false,
    },
    NUXT_B9002: {
      why: (p: { count: number, handlers: string }) => `${p.count} Nitro v2 handler${p.count === 1 ? ' has' : 's have'} no \`route\`, which Nitro v3 requires:\n  - ${p.handlers}`,
      fix: 'They have been registered as middleware on `/**`. Set `middleware: true` on each handler that runs for every request, or give it an explicit `route`. Report it to the module author if the handler is not your own.',
      docs: false,
    },
    NUXT_B9003: {
      why: (p: { count: number, modules: string }) => `Nitro v2 compatibility was applied to server code from ${p.count} module${p.count === 1 ? '' : 's'}, because of what it imports:\n  - ${p.modules}`,
      fix: 'This layer is transitional and will be removed in Nuxt 6. Update the module to import from `nuxt/server`, registering the portable file alongside the one it ships today, or report it to the module author if the module is not your own.',
      docs: false,
    },
    NUXT_B9004: {
      why: (p: { count: number, handlers: string }) => `${p.count} Nitro v2 middleware handler${p.count === 1 ? '' : 's'} ran for every path below ${p.count === 1 ? 'its' : 'their'} \`route\` in Nitro v2, which matches routed middleware exactly in Nitro v3, so ${p.count === 1 ? 'it was' : 'they were'} registered on a wildcard route:\n  - ${p.handlers}`,
      fix: 'Give each middleware the `route` it needs, ending in `/**` if it has to keep running for sub-paths. Nitro v2 also stripped the route from `event.path`; the layer keeps doing so, but a migrated handler reads the full path.',
      docs: false,
    },
    NUXT_B9005: {
      why: (p: { count: number, files: string }) => `${p.count} file${p.count === 1 ? '' : 's'} in your server code use${p.count === 1 ? 's' : ''} Nitro v2 or h3 v1 APIs, which Nitro v3 does not provide:\n  - ${p.files}`,
      fix: 'Move these imports to `nuxt/server` (or `nitro/h3` and `nitro/*`), and read the request from `event.req` rather than `event.node`. To ship before migrating, enable `nitroLegacy`.',
      docs: false,
    },
    NUXT_B9009: {
      why: (p: { count: number, version: string, files: string }) => `${p.count} file${p.count === 1 ? '' : 's'} in your server code import${p.count === 1 ? 's' : ''} from \`h3\`, which your project resolves to \`h3@${p.version}\`. Nitro v3 uses h3 v2, and h3 v1 helpers do not work with its events:\n  - ${p.files}`,
      fix: 'Remove `h3` from your dependencies and import from `nuxt/server` (or `nitro/h3`) instead. To ship before migrating, enable `nitroLegacy.h3`, which resolves `h3` to the h3 v1 helpers.',
      docs: false,
    },
    NUXT_B9010: {
      why: (p: { file: string, specifier: string }) => `\`${p.file}\` imports \`${p.specifier}\`, a path inside Nitro v2 that Nitro v3 does not provide.`,
      fix: 'Import from `nuxt/server` (or `nitro/h3` and `nitro/*`) instead. While you migrate, `nitropack/runtime` still resolves, to the Nitro v2 compatibility layer. Report it to the package author if the file is not your own.',
      docs: false,
    },
    NUXT_B9013: {
      why: (p: { count: number, files: string }) => `${p.count} server file${p.count === 1 ? ' has a suffix in its name' : 's have a suffix in their names'} that Nitro v3 rejects unless it is listed in \`scanSuffixes\`. The Nitro v2 compatibility layer added ${p.count === 1 ? 'it' : 'them'} to \`nitro.scanSuffixes\`, which keeps a suffix part of the name as Nitro v2 did:\n  - ${p.files}`,
      fix: (p: { suffixes: string }) => `This layer is transitional and will be removed in Nuxt 6. Rename the files, or add ${p.suffixes} to \`nitro.scanSuffixes\` in your \`nuxt.config\` to keep the names.`,
      docs: false,
    },
    NUXT_B9015: {
      why: (p: { count: number, aliases: string }) => `${p.count} server alias${p.count === 1 ? '' : 'es'} pointed \`h3\` at h3 v1, which does not work with Nitro v3 events, and ${p.count === 1 ? 'was' : 'were'} removed, so that \`h3\` resolves to the h3 v1 helpers of \`nitroLegacy.h3\` in Nitro v2 server code and to h3 v2 elsewhere:\n  - ${p.aliases}`,
      fix: 'Remove the alias from your configuration, or report it to the author of the module that sets it.',
      docs: false,
    },
    NUXT_B9016: {
      why: (p: { base: string, driver: string, error: string }) => `\`nitro.storage\` cannot read or write \`${p.base}:\` at build time, because its \`${p.driver}\` driver failed to load: ${p.error}`,
      fix: 'Check that the driver can be imported from your project, or report it to the author of the module that reads this storage at build time.',
      docs: false,
    },
  },
})
