import { defineDiagnostics } from 'nostics'
import { docsBase, reporters } from './_shared.ts'

/**
 * B5xxx
 * Configuration diagnostics.
 *
 * @internal
 */
export const configDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters,
  codes: {
    NUXT_B5001: {
      why: (p: { fallback: string }) => `No \`compatibilityDate\` is set in \`nuxt.config\`, so the \`${p.fallback}\` fallback is being used.`,
      fix: (p: { latest: string }) => `Add \`compatibilityDate: '${p.latest}'\` to your \`nuxt.config.ts\`.`,
    },
    NUXT_B5002: {
      why: (p: { rootDir: string }) => `\`@nuxt/webpack-builder\` could not be installed in \`${p.rootDir}\`.`,
      fix: (p: { installCommand: string }) => `Install it manually with \`${p.installCommand}\`, or change the \`builder\` option to \`vite\` in \`nuxt.config\`.`,
      docs: false,
    },
    NUXT_B5003: {
      why: (p: { key: string }) => `The \`app\` namespace is reserved for Nuxt and exposed to the browser, but \`runtimeConfig.app.${p.key}\` is set.`,
      fix: 'Move the key to `runtimeConfig.public` or a custom namespace.',
    },
    NUXT_B5004: {
      why: (p: { files: string }) => `External configuration files are not supported: ${p.files}.`,
      fix: 'Move these configurations into `nuxt.config.ts` and delete the external config files.',
    },
    NUXT_B5005: {
      why: (p: { filePath: string }) => `Nuxt schema could not be loaded from \`${p.filePath}\`.`,
      fix: 'Ensure the file exports a valid object with `defineNuxtSchema()` or as a plain object.',
      docs: false,
    },
    NUXT_B5006: {
      why: (p: { option: string }) => `\`${p.option}\` is used in dev mode, which causes a memory leak.`,
      fix: 'Remove the hash option from your webpack config.',
      docs: false,
    },
    NUXT_B5007: {
      why: 'The webpack server config `target` is not set to "node".',
      fix: 'Set `target: "node"` in your webpack server configuration.',
      docs: false,
    },
    NUXT_B5009: {
      why: '`@parcel/watcher` cannot be resolved in your project, so `chokidar` is being used instead.',
      fix: (p: { installCommand: string }) => `Install \`@parcel/watcher\` for better file watching: \`${p.installCommand}\`.`,
      docs: false,
    },
    NUXT_B5010: {
      why: (p: { names: string }) => `Required packages are not installed: ${p.names}.`,
      fix: (p: { installCommand: string, hint?: string }) => `${p.hint ? `${p.hint} Alternatively, run` : 'Run'} \`${p.installCommand}\` to install them.`,
      docs: false,
    },
    NUXT_B5011: {
      why: (p: { name: string }) => `Package \`${p.name}\` is missing.`,
      fix: (p: { name: string }) => `Run \`npx nuxt add ${p.name}\` to install it.`,
      docs: false,
    },
    NUXT_B5017: {
      why: (p: { filePath: string, error: string }) => `The config file \`${p.filePath}\` could not be loaded: ${p.error}`,
      fix: (p: { hint: string, installCommand?: string }) => p.installCommand ? `${p.hint} Alternatively, run \`${p.installCommand}\` and Nuxt will load it through jiti instead.` : p.hint,
      docs: false,
    },
    NUXT_B5018: {
      why: (p: { source: string }) => `Extending from \`${p.source}\` downloads the layer at build time, which needs the \`giget\` package.`,
      fix: (p: { source: string, installCommand: string }) => `Add the layer to \`package.json\` instead, so it is pinned and in your lockfile (for example \`"my-layer": "${p.source.replace(/^gh:/, 'github:')}#<commit>"\`), then extend from its package name. Otherwise run \`${p.installCommand}\` to keep downloading it.`,
      docs: false,
    },
    NUXT_B5019: {
      why: (p: { filePath: string }) => `The Nuxt schema in \`${p.filePath}\` was skipped because \`jiti\` is not installed. A schema file's JSDoc annotations are read by an import-time transform, which is the one part of loading it the runtime cannot do on its own.`,
      fix: (p: { installCommand: string, hint?: string }) => `${p.hint ? `${p.hint} Alternatively, run` : 'Run'} \`${p.installCommand}\` to load it, or remove the \`nuxt.schema\` file.`,
      docs: false,
    },
    NUXT_B5021: {
      why: (p: { filePath: string, error: string }) => `The config file \`${p.filePath}\` was loaded as native ESM, which does not provide the CommonJS globals: ${p.error}`,
      fix: (p: { installCommand: string }) => `Use \`import.meta.url\`, \`import.meta.dirname\` or \`createRequire(import.meta.url)\` from \`node:module\` instead of \`__dirname\`, \`__filename\` and \`require\`. Alternatively, run \`${p.installCommand}\` and Nuxt will load the file through jiti, which provides them.`,
      docs: false,
    },
    NUXT_B5022: {
      why: 'A `nuxt.config` in yaml, toml, jsonc or json5 is parsed by the `confbox` package, which is not installed.',
      fix: (p: { installCommand: string }) => `Run \`${p.installCommand}\`, or rename your config to \`nuxt.config.ts\`.`,
      docs: false,
    },
    NUXT_B5023: {
      why: (p: { filePath: string, error: string }) => `The config file \`${p.filePath}\` was loaded through jiti because the runtime could not load it: ${p.error}`,
      fix: (p: { hint: string, installCommand?: string }) => p.installCommand ? `${p.hint} Your project does not depend on jiti, so run \`${p.installCommand}\` if you want to keep loading it through jiti.` : p.hint,
      docs: false,
    },
    NUXT_B5024: {
      why: '`vue.vapor` requires vue `3.6.0` or later, so vapor mode has been disabled.',
      fix: 'Upgrade to vue `3.6.0` or later, or remove `vue.vapor` from your `nuxt.config`.',
      docs: false,
    },
    NUXT_B5025: {
      why: (p: { entry: string }) => `\`css\` entries are resolved as module ids, not relative to \`nuxt.config\`, so \`${p.entry}\` may not resolve to the intended file.`,
      fix: (p: { replacement: string }) => `Replace it with ${p.replacement}.`,
      docs: false,
    },
    NUXT_B5026: {
      why: (p: { entry: string, resolved?: string }) => `\`css\` entry \`${p.entry}\` could not be found${p.resolved ? ` (resolved to \`${p.resolved}\`)` : ''}.`,
      fix: 'Ensure the file exists, or remove the entry from `css` in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B5028: {
      why: 'A generated development secret is being used because `runtimeConfig.appSecret` is unset.',
      fix: 'Set `NUXT_APP_SECRET` in your `.env` to the output of `openssl rand -base64 32`. Builds do not generate a secret.',
      docs: false,
    },
    NUXT_B5030: {
      why: (p: { options: string }) => `These experimental options were removed in Nuxt 5 and are ignored: ${p.options}. The behaviour they controlled is no longer configurable.`,
      fix: 'Remove them from `experimental` in your `nuxt.config`. See `https://nuxt.com/docs/5.x/getting-started/upgrade#removed-configuration-options`.',
      docs: false,
    },
    NUXT_B5031: {
      why: (p: { path: string, error?: string }) => `The schema for \`${p.path}\` cannot be converted to JSON Schema${p.error ? `: ${p.error}` : '.'}`,
      fix: 'Use a schema that implements Standard JSON Schema (such as Zod or ArkType, or Valibot with `toStandardJsonSchema()`), without transforms.',
    },
    NUXT_B5032: {
      why: (p: { issues: string }) => `The runtime config does not match its schema with the current environment:\n  - ${p.issues}`,
      fix: 'Set the listed environment variables before starting the server, or update the schema or default value in `runtimeConfig`.',
      docs: false,
    },
    NUXT_B5033: {
      why: (p: { path: string }) => `\`${p.path}\` is a schema, but schemas can only be declared in \`nuxt.config\` or with \`updateRuntimeConfig()\`.`,
      fix: 'In a module, pass the schema to `updateRuntimeConfig()` from `@nuxt/kit` instead of assigning it to `nuxt.options.runtimeConfig`. Report it to the module author if the module is not your own.',
    },
    NUXT_B5034: {
      why: (p: { path: string }) => `The schema for \`${p.path}\` set by a module replaces one set by another module.`,
      fix: 'Declare the schema in `nuxt.config` to choose one, or report the conflict to the module authors.',
      docs: false,
    },
    NUXT_B5035: {
      why: '`experimental.clientFallback` and `<NuxtClientFallback>` are deprecated: `<NuxtErrorBoundary>` now catches server-side errors and can retry on the client.',
      fix: 'Replace `<NuxtClientFallback>` with `<NuxtErrorBoundary retry-on-client>`, moving fallback content into the `#error` slot (and dropping `retry-on-client` where you used `keep-fallback`). Make sure `experimental.ssrErrorBoundary` is enabled, then remove `experimental.clientFallback` from your `nuxt.config`.',
      docs: false,
    },
    NUXT_B5036: {
      why: (p: { filePath: string, error: string }) => `The Nuxt schema in \`${p.filePath}\` was skipped because the runtime could not load it: ${p.error}`,
      fix: (p: { hint: string, installCommand?: string }) => p.installCommand ? `${p.hint} Alternatively, run \`${p.installCommand}\` and Nuxt will load it through jiti instead.` : p.hint,
      docs: false,
    },
    NUXT_B5037: {
      why: (p: { filePath: string, error: string }) => `The Nuxt schema in \`${p.filePath}\` was loaded through jiti because the runtime could not load it: ${p.error}`,
      fix: (p: { hint: string, installCommand?: string }) => p.installCommand ? `${p.hint} Your project does not depend on jiti, so run \`${p.installCommand}\` if you want to keep loading it through jiti.` : p.hint,
      docs: false,
    },
    NUXT_B5038: {
      why: (p: { variable: string, version: string }) => `\`${p.variable}\` is set, but Node.js ${p.version} does not route build-time requests through it unless its built-in proxy support is turned on.`,
      fix: 'Set `NODE_USE_ENV_PROXY=1` to send `fetch`, `node:http` and `node:https` requests through the proxy, or upgrade to Node.js 24. Set `NODE_USE_ENV_PROXY=0` to keep requests direct and silence this warning.',
      docs: false,
    },
    NUXT_B5040: {
      why: (p: { filePath: string }) => `The config file \`${p.filePath}\` uses ES module syntax, but its \`package.json\` does not declare a module type, so Node.js has to parse it twice to load it.`,
      fix: (p: { packageJson: string }) => `Add \`"type": "module"\` to \`${p.packageJson}\`.`,
      docs: false,
    },
    NUXT_B5043: {
      why: (p: { options: string }) => `These options were removed in Nuxt 5 and are ignored: ${p.options}.`,
      fix: 'Remove them from your `nuxt.config`. See `https://nuxt.com/docs/5.x/getting-started/upgrade#removed-configuration-options`.',
      docs: false,
    },
    NUXT_B5045: {
      why: (p: { filePath: string }) => `\`${p.filePath}\` was skipped, because \`nuxt.schema\` files are no longer supported.`,
      fix: 'Declare app config schemas in `appConfig` in `nuxt.config`, and augment `NuxtConfig` to type custom `nuxt.config` keys. See `https://nuxt.com/docs/5.x/getting-started/upgrade#nuxtschema-files-are-removed`.',
      docs: false,
    },
    NUXT_B5046: {
      why: (p: { path: string }) => `\`${p.path}\` is a schema, but schemas can only be declared in \`nuxt.config\` or with \`updateAppConfig()\`.`,
      fix: 'In a module, pass the schema to `updateAppConfig()` from `@nuxt/kit` instead of assigning it to `nuxt.options.appConfig`. Report it to the module author if the module is not your own.',
    },
    NUXT_B5047: {
      why: (p: { builder: string }) => `\`experimental.componentIslands: 'v2'\` requires the Vite builder, but \`${p.builder}\` is configured.`,
      fix: 'Set `builder: \'vite\'` in your `nuxt.config`, or use a different `experimental.componentIslands` mode.',
      docs: false,
    },
    NUXT_B5048: {
      why: (p: { issues: string }) => `The app config set in \`nuxt.config\` or by a module does not match its schema:\n  - ${p.issues}`,
      fix: 'Update the listed values in `appConfig` in `nuxt.config`, or the schema they are declared with.',
      docs: false,
    },
    NUXT_B5049: {
      why: '`extendNuxtSchema()` does nothing on Nuxt 5, where `nuxt.schema` files are no longer read.',
      fix: 'Declare the schema in the `appConfig` option of `nuxt.config`, or pass it to `updateAppConfig()`. See `https://nuxt.com/docs/5.x/getting-started/upgrade#nuxtschema-files-are-removed`.',
      docs: false,
    },
    NUXT_B5051: {
      why: '`experimental.componentIslands: \'v2\'` is not supported on Nitro v2, but `@nuxt/nitropack-server` is the server builder.',
      fix: 'Build with Nitro v3 by removing `server.builder: \'@nuxt/nitropack-server\'` or the `nitropack` dependency, or use a different `experimental.componentIslands` mode.',
      docs: false,
    },
  },
})
