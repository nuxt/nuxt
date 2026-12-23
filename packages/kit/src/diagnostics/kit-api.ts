import { defineDiagnostics } from 'nostics'
import { docsBase, reporters } from './_shared.ts'

/**
 * B8xxx
 * Kit API diagnostics.
 */
export const kitDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters,
  codes: {
    NUXT_B8001: {
      why: 'The active Nuxt instance is unavailable in the current context.',
      fix: 'Call this within a Nuxt module `setup()` function, or inside a `nuxt.hook()` callback.',
      docs: false,
    },
    NUXT_B8002: {
      why: 'The `base` argument to `createResolver(base)` is missing.',
      fix: 'Pass `import.meta.url` or a directory path as the `base` argument to `createResolver()`.',
      docs: false,
    },
    NUXT_B8003: {
      why: 'Nitro is not initialized yet: `useNitro()` was called before the `ready` hook ran.',
      fix: 'Move the `useNitro()` call inside a hook that runs after initialization, such as `nuxt.hook(\'ready\', () => { ... })`.',
      docs: false,
    },
    NUXT_B8004: {
      why: (p: { issues: string }) => `Nuxt compatibility issues were found:\n${p.issues}`,
      fix: 'Update the module to support the current Nuxt version, or check if a newer version of the module is available.',
      docs: false,
    },
    NUXT_B8005: {
      why: 'The Nuxt version cannot be determined: no current instance was passed.',
      fix: 'Pass a valid Nuxt instance to `getNuxtVersion()`, or ensure `useNuxt()` is available in the current context.',
      docs: false,
    },
    NUXT_B8006: {
      why: (p: { cwd: string }) => `No Nuxt version could be found from \`${p.cwd}\`.`,
      fix: (p: { installCommand: string }) => `Run \`${p.installCommand}\` in your project directory to install Nuxt.`,
      docs: false,
    },
    NUXT_B8007: {
      why: (p: { template: string }) => `The type template filename \`${p.template}\` is invalid.`,
      fix: 'Rename the template filename to end with `.d.ts`.',
      docs: false,
    },
    NUXT_B8008: {
      why: (p: { template: string }) => `The template value is invalid: ${p.template}.`,
      fix: 'Pass a valid template object or a string path to `addTemplate()`.',
      docs: false,
    },
    NUXT_B8009: {
      why: (p: { template: string }) => `The template was not found at \`${p.template}\`.`,
      fix: 'Check that the `src` path exists and is an absolute path or resolvable from the module directory.',
      docs: false,
    },
    NUXT_B8010: {
      why: (p: { template: string }) => `The template \`${p.template}\` provides neither \`getContents\` nor \`src\`.`,
      fix: 'Add a `getContents` function or a `src` path to the template object.',
      docs: false,
    },
    NUXT_B8011: {
      why: (p: { template: string }) => `The template is missing a \`filename\`: ${p.template}.`,
      fix: 'Add a `filename` property to the template object, or provide a `src` path so the filename can be derived from it.',
      docs: false,
    },
    NUXT_B8012: {
      why: (p: { name: string }) => `\`${p.name}\` was used outside of a Nuxt context.`,
      fix: 'Register this module in the `modules` array of `nuxt.config` rather than calling it directly.',
      docs: false,
    },
    NUXT_B8013: {
      why: (p: { message: string }) => p.message,
      fix: 'Update the module to a version that supports the current Nuxt version, or set `experimental.enforceModuleCompatibility` to `true` to make this a fatal error.',
      docs: false,
    },
    NUXT_B8014: {
      why: (p: { name: string, time: number }) => `Module \`${p.name}\` was slow to set up, taking \`${p.time}ms\`.`,
      fix: 'Defer expensive operations to a later hook (e.g. `build:before`) to reduce startup time.',
      docs: false,
    },
    NUXT_B8015: {
      why: (p: { received: string }) => `A Nuxt module must be a function or a string to import. Received: \`${p.received}\`.`,
      fix: 'Pass a module function or a string package name to the `modules` array in `nuxt.config`.',
      docs: false,
    },
    NUXT_B8016: {
      why: (p: { module: string }) => `The Nuxt module \`${p.module}\` is not a function.`,
      fix: 'Ensure the module has a default export that is a function, using `defineNuxtModule()` to create a valid module.',
      docs: false,
    },
    NUXT_B8017: {
      why: (p: { module: string }) => `The module \`${p.module}\` could not be loaded. It may not be installed.`,
      fix: (p: { installCommand?: string }) => p.installCommand ? `Run \`${p.installCommand}\` to install it.` : 'Check that the module path exists and points to a valid Nuxt module.',
      docs: false,
    },
    NUXT_B8018: {
      why: (p: { module: string, error: string }) => `An error occurred while importing the module \`${p.module}\`: ${p.error}.`,
      fix: 'A sub-dependency of this module is missing. Install it, or check that the module is compatible with the current environment.',
      docs: false,
    },
    NUXT_B8019: {
      why: (p: { phase: string, name: string, error: string }) => `An error occurred while executing the ${p.phase} hook for module \`${p.name}\`: ${p.error}.`,
      fix: 'Check the module\'s install/upgrade hook implementation, or report this issue to the module author.',
      docs: false,
    },
    NUXT_B8020: {
      why: (p: { module: string, error: string }) => `The module \`${p.module}\` could not be loaded: ${p.error}`,
      fix: (p: { hint: string, installCommand?: string }) => p.installCommand ? `${p.hint} Alternatively, run \`${p.installCommand}\` and Nuxt will load it through jiti instead.` : p.hint,
      docs: false,
    },
    NUXT_B8021: {
      why: 'The deprecated `requireModule` helper needs `jiti`, which is an optional peer dependency and is not installed.',
      fix: 'Use `importModule` instead, which loads the file with the runtime\'s own loader. If the calling code cannot be made async, add `jiti` to your project.',
      docs: false,
    },
    NUXT_B8022: {
      why: (p: { specifiers: string }) => `Scanning a module for its export names needs a parser (\`${p.specifiers}\`), and neither could be loaded.`,
      fix: 'Add `oxc-parser` to your project; every supported version of Nuxt already ships a package that can be used here.',
      docs: false,
    },
    NUXT_B8023: {
      why: (p: { module: string, error: string }) => `The module \`${p.module}\` was loaded through jiti because the runtime could not load it: ${p.error}`,
      fix: (p: { hint: string, installCommand?: string, local: boolean }) => {
        const hint = p.local ? p.hint : `Report it to the module author: ${p.hint}`
        return p.installCommand ? `${hint} Your project does not list \`jiti\` in \`package.json\`, so the copy that loaded it may not stay installed. Run \`${p.installCommand}\` if you want to keep loading it through jiti.` : hint
      },
      docs: false,
    },
    NUXT_B8024: {
      why: (p: { api: string, declared: string, host: string }) => `A \`${p.api}\` registration was skipped because this project's server runs \`${p.host}\`.${p.declared ? ` It provided implementations for \`${p.declared}\`.` : ''}`,
      fix: 'Provide an implementation the server can run: `nuxt/server` code runs everywhere. Report it to the module author if the module is not your own.',
      docs: false,
    },
    NUXT_B8025: {
      why: (p: { api: string, value: string }) => `\`${p.api}\` was passed a \`${p.value}\` variant, which is not a server API it accepts.`,
      fix: (p: { accepted: string }) => `Key the variants by the server API the code is written against (\`${p.accepted}\`), or pass a single path: the registered file's imports say which API it uses.`,
      docs: false,
    },
    NUXT_B8026: {
      why: (p: { name: string, issues: string }) => `The options for module \`${p.name}\` do not match its schema:\n  - ${p.issues}`,
      fix: (p: { configKey?: string }) => `${p.configKey ? `Update \`${p.configKey}\` in \`nuxt.config\`, or the inline options passed with the module,` : 'Update the inline options passed with the module'} to match the schema. Report it to the module author if the error is in options you did not set.`,
      docs: false,
    },
    NUXT_B8027: {
      why: (p: { name: string }) => `Module \`${p.name}\` passes an \`untyped\` schema object to \`schema\` in \`defineNuxtModule()\`. Support for it will be removed in Nuxt 6.`,
      fix: 'Pass a Standard Schema (such as a Zod, Valibot or ArkType object) to `schema`, or move the default values to `defaults`. Report it to the module author if the module is not your own.',
      docs: false,
    },
    NUXT_B8028: {
      why: (p: { specifier: string }) => `The Nitro virtual template \`${p.specifier}\` needs the Nuxt instance while Nitro renders it.`,
      fix: 'Pass the `nuxt` instance from `setup()` to the template instead of calling `useNuxt()` from it. Nuxt currently falls back to rendering the template in the Nuxt context, but this fallback will be removed before the stable release of Nuxt 5. Report it to the module author if the module is not your own.',
      docs: false,
    },
    NUXT_B8029: {
      why: (p: { builder: string }) => `This project's server builder (\`${p.builder}\`) does not run Nitro, so \`useNitro()\` has no instance to return.`,
      fix: 'Use `tryUseNitro()` and skip the Nitro-specific work when it returns nothing, or configure a `server.builder` backed by Nitro.',
      docs: false,
    },
    NUXT_B8030: {
      why: '`client` is the app\'s browser environment, so it cannot be declared as an app server environment.',
      fix: 'Pass the name of a server environment to `addAppServerEnvironment()`. Report it to the module author if the module is not your own.',
      docs: false,
    },
    NUXT_B8031: {
      why: 'Import protection cannot be turned off for `ssr`, the app\'s own server environment.',
      fix: 'Remove `importProtection: false`, or declare a separate environment for the code that needs it. Report it to the module author if the module is not your own.',
      docs: false,
    },
    NUXT_B8032: {
      why: (p: { environments: string }) => `\`addVitePlugin()\` was given environments that only exist with the Vite Environment API (${p.environments}), so the plugin is not installed in them.`,
      fix: 'Only pass `client` and `ssr` to `env` when the Vite Environment API is disabled. Report it to the module author if the module is not your own.',
      docs: false,
    },
  },
})
