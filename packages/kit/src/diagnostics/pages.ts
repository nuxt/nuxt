import { defineDiagnostics } from 'nostics'
import { docsBase, reporters } from './_shared.ts'

/**
 * B4xxx
 * Pages / routing diagnostics.
 *
 * @internal
 */
export const pageDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters,
  codes: {
    NUXT_B4001: {
      why: (p: { pathname: string }) => `The file \`${p.pathname}\` is empty, so it cannot be a valid page.`,
      fix: 'Add a `<template>` block to the page file, or remove the empty file from the `pages/` directory.',
      docs: false,
    },
    NUXT_B4002: {
      why: 'An `await` expression is used in a variable referenced by `definePageMeta`, which runs synchronously.',
      fix: (p: { codeSnippet: string, offset: number }) => `Move the \`await\` outside of variables referenced in \`definePageMeta\`, or use a static value instead (near offset ${p.offset}): ${p.codeSnippet}`,
      docs: false,
    },
    NUXT_B4003: {
      why: (p: { callCount: number, file: string }) => `\`definePageMeta()\` is called ${p.callCount} times in \`${p.file}\`, but only one call is allowed.`,
      fix: 'Merge all `definePageMeta()` calls into a single call.',
      docs: false,
    },
    NUXT_B4004: {
      why: (p: { file: string, existingFile: string }) => `The route name generated for \`${p.file}\` collides with the one already generated for \`${p.existingFile}\`.`,
      fix: 'Set a custom name using `definePageMeta` within one of the page files.',
      docs: false,
    },
    NUXT_B4005: {
      why: (p: { fnName: string, file: string, receivedType: string }) => `\`${p.fnName}\` was called with a \`${p.receivedType}\` instead of an object literal (reading \`${p.file}\`).`,
      fix: (p: { fnName: string }) => `Pass a plain object literal to \`${p.fnName}()\`, e.g. \`${p.fnName}({ ... })\`. Variables and function calls are not supported.`,
      docs: false,
    },
    NUXT_B4006: {
      why: (p: { fnName: string, file: string }) => `\`${p.fnName}\` was called with a non-serializable object literal (reading \`${p.file}\`).`,
      fix: 'Use only JSON-serializable values (strings, numbers, booleans, arrays, plain objects) in `defineRouteRules()`.',
      docs: false,
    },
    NUXT_B4007: {
      why: (p: { fnName: string, file: string }) => `\`${p.fnName}\` is called conditionally or used as an expression in \`${p.file}\`, but it is a compiler macro that is extracted at build time and always applies.`,
      fix: (p: { fnName: string }) => `Call \`${p.fnName}({ ... })\` once, as a statement at the top level of the \`<script setup>\` block (or of \`setup()\` in a page that does not use \`<script setup>\`).`,
      docs: false,
    },
    NUXT_B4008: {
      why: 'Server pages with `ssr: false` are not supported while component islands are auto-detected.',
      fix: 'Set `experimental.componentIslands` to `true`.',
      docs: false,
    },
    NUXT_B4009: {
      why: (p: { file: string }) => `No layout name could be resolved for \`${p.file}\` (\`index\` is ignored for the purpose of creating a layout name).`,
      fix: 'Rename the layout file to something other than `index` (e.g. `layouts/default.vue`).',
      docs: false,
    },
    NUXT_B4010: {
      why: (p: { file: string }) => `No middleware name could be resolved for \`${p.file}\` (\`index\` is ignored for the purpose of creating a middleware name).`,
      fix: 'Rename the middleware file to something other than `index` (e.g. `middleware/auth.ts`).',
      docs: false,
    },
    NUXT_B4011: {
      why: (p: { message: string }) => `While building the page tree: ${p.message}`,
      fix: 'Check the page file naming and directory structure for issues.',
      docs: false,
    },
    NUXT_B4012: {
      why: (p: { event: string, path: string }) => `The incremental route update for \`${p.event}\` on \`${p.path}\` failed, so a full rebuild was performed.`,
      fix: 'This is usually harmless: the full rebuild will recover. If it happens repeatedly, check for unusual file naming in `pages/`.',
      docs: false,
    },
    NUXT_B4013: {
      why: (p: { name: string, foundPath: string }) => `A \`${p.name}\` middleware already exists at \`${p.foundPath}\`.`,
      fix: 'Set `override: true` to replace it.',
      docs: false,
    },
    NUXT_B4014: {
      why: (p: { layoutName: string, existingPath: string, newPath: string }) => `Layout \`${p.layoutName}\` is already provided by \`${p.existingPath}\` and was not overridden with \`${p.newPath}\`.`,
      fix: 'Rename one of the layouts, or remove the duplicate layout registration.',
      docs: false,
    },
    NUXT_B4015: {
      why: (p: { asset: string, route: string, page?: string }) => `The public asset \`${p.asset}\` is served at \`${p.route}\` and overrides the page route${p.page ? ` defined in \`${p.page}\`` : ''}.`,
      fix: 'Rename or move the public asset, change its public asset base URL, or remove the conflicting page.',
      docs: false,
    },
    NUXT_B4016: {
      why: (p: { path: string, detail: string }) => `Inline route rules for \`${p.path}\` cannot be represented exactly by Nitro route rules, so they were not applied: ${p.detail}.`,
      fix: 'Define the affected route rules explicitly in `nitro.routeRules`.',
      docs: false,
    },
    NUXT_B4017: {
      why: (p: { path: string, pattern: string }) => `Inline route rules for \`${p.path}\` generated \`${p.pattern}\`, which is already used by another page.`,
      fix: 'The later inline route rules override the earlier ones. Use distinct routes, or define the rules explicitly in `nitro.routeRules`.',
      docs: false,
    },
    NUXT_B4018: {
      why: (p: { paths: string[] }) => `Some page routes could not be analysed statically, so \`experimental.early404\` has been disabled: ${p.paths.map(path => `\`${path}\``).join(', ')}.`,
      fix: 'Set `path` and `alias` to string literals in `definePageMeta` and simplify the affected page paths, or disable `experimental.early404`.',
      docs: false,
    },
    NUXT_B4019: {
      why: 'A root-level catch-all page matches every path, so `experimental.early404` has no effect and has been disabled.',
      fix: 'Remove the root-level catch-all page, or disable `experimental.early404`.',
      docs: false,
    },
    NUXT_B4020: {
      why: (p: { file: string }) => `The \`router.options\` file at \`${p.file}\` may modify \`routes\`, which cannot be reflected in the build-time route patterns, so \`experimental.early404\` has been disabled.`,
      fix: 'Add or change routes with the `pages:extend` hook instead of `routes` in `router.options`, or disable `experimental.early404`.',
      docs: false,
    },
    NUXT_B4021: {
      why: (p: { paths: string }) => `\`ssr: false\` and \`noScripts\` both apply to ${p.paths}, which leaves nothing to render the route: the server emits an empty shell and no client bundle is loaded to fill it.`,
      fix: 'Remove one of the two rules.',
      docs: false,
    },
    NUXT_B4022: {
      why: (p: { route: string, part: string }) => `The route rule \`${p.route}\` has a regex constraint that depends on letter case (\`${p.part}\`), so it cannot be matched with \`router.options.caseSensitive: false\`.`,
      fix: 'Request paths are lower-cased before they are matched, so write the constraint for lower-case letters (such as `[a-z]` instead of `[A-Z]`), or set `router.options.caseSensitive` to `true`.',
      docs: false,
    },
    NUXT_B4023: {
      why: (p: { file: string, key: string }) => `The \`router.options\` file at \`${p.file}\` sets \`${p.key}\`, which is only read from \`router.options.${p.key}\` in \`nuxt.config\`.`,
      fix: (p: { key: string }) => `Move \`${p.key}\` to \`router.options\` in your \`nuxt.config\`.`,
      docs: false,
    },
    NUXT_B4024: {
      why: (p: { key: string }) => `\`definePageMeta()\` reads \`${p.key}\` from the page's setup scope, which is not available outside the component.`,
      fix: (p: { key: string }) => `Use a static value for \`${p.key}\`, or import it from another module.`,
      docs: false,
    },
    NUXT_B4025: {
      why: (p: { tag: string, attribute: string, to: string, file: string }) => `\`<${p.tag} ${p.attribute}="${p.to}">\` in \`${p.file}\` does not match any page route.`,
      fix: 'Check the path for typos or add a page for it. To link to a server route, a file in `public/` or another site, set the `external` prop.',
    },
    NUXT_B4026: {
      why: (p: { route: string, part: string }) => `The route rule \`${p.route}\` has a regex constraint that depends on percent-encoding (\`${p.part}\`), so it cannot be matched the way it reads.`,
      fix: 'Route rules are matched against the percent-encoded path, so a constraint can only match characters that are not encoded, such as `[a-z0-9-]+`, and cannot use a word boundary (`\\b` or `\\B`). To match any value, use a parameter without a constraint (such as `:slug`).',
      docs: false,
    },
    NUXT_B4027: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has more than one \`*\`, \`**\`, \`:name+\` or \`:name*\`, and a route rule pattern can have only one.`,
      fix: 'Keep one of them and replace the others with named parameters, for example `/:post/comments/**` instead of `/*/comments/**`. A `*` at the end of a pattern matches any number of segments.',
      docs: false,
    },
    NUXT_B4028: {
      why: (p: { name: string, path: string, file: string, existingPath: string, existingFile: string }) => `The route \`${p.path}\` (\`${p.file}\`) is named \`${p.name}\`, which is already used by \`${p.existingPath}\` (\`${p.existingFile}\`), so \`${p.existingPath}\` cannot be reached.`,
      fix: 'Give each route a unique name, for example with `definePageMeta({ name })`.',
      docs: false,
    },
    NUXT_B4029: {
      why: (p: { route: string, part: string }) => `The route rule \`${p.route}\` contains \`${p.part}\`, which matches different paths with Nitro v3 than with nitropack.`,
      fix: 'Check that the rule still covers only the paths it should. With Nitro v3, a single `*` and `(.*)` match any number of segments, so use a named parameter such as `/blog/:slug` to match exactly one. A `**` followed by more of the pattern requires that suffix. A parameter name ends at the first character that is not a letter, digit or `_`, so `:user-id` is the parameter `:user` followed by `-id`. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4030: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has a \`*\` before the end of the pattern. With Nitro v3, a \`*\` can only end a route rule pattern.`,
      fix: 'Use a named parameter such as `/:post/comments` to match one segment, or end the pattern with `*` or `**` to match any number of segments. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4031: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has a group (\`{…}\` or \`(…)\` without a parameter name), and route rule patterns do not support groups.`,
      fix: 'Write a route rule for each path the group matches, for example `/book` and `/books` instead of `/book{s}?`, and give a regex constraint a parameter name, such as `/:id(\\d+)` instead of `/(\\d+)`. To match `{`, `}`, `(` or `)` literally, escape it with `\\`. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4032: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has an optional parameter that is not its last segment. An optional parameter must be a segment of its own and end a route rule pattern.`,
      fix: 'Write one route rule with the parameter and one without, for example `/users/:id/posts` and `/users/posts` instead of `/users/:id?/posts`, or `/files/report-:id` and `/files/report-` instead of `/files/report-:id?`. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4033: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has \`**\`, \`:name+\` or \`:name*\` before its last segment. A catch-all can only end a route rule pattern.`,
      fix: 'Use a named parameter such as `/blog/:slug/comments` to match one segment, or end the pattern with the catch-all, such as `/blog/**`, to match any number of segments. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4034: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has a \`*\` in a segment with other characters. A \`*\` matches any number of segments, so it must be a segment of its own.`,
      fix: 'Use a named parameter such as `/files/report-:name` to match one segment, or end the pattern with a `*` segment, such as `/files/*`, to match any number of segments. To match `*` literally, escape it with `\\`. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4035: {
      why: (p: { route: string, escape: string }) => `The route rule \`${p.route}\` in \`routeRules\` has a percent-encoded reserved or pattern character (\`${p.escape}\`), and route rule patterns do not support them.`,
      fix: 'Write the character itself, escaped with `\\` if it is pattern syntax (such as `\\:` or `\\{`). Characters outside ASCII can stay percent-encoded. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4036: {
      why: (p: { route: string }) => `The route rule \`${p.route}\` in \`routeRules\` has a parameter with the constraint \`(.*)\`. With Nitro v3, \`(.*)\` matches any number of segments, the same paths as \`**\`, and route rule patterns support only the \`**\` form.`,
      fix: 'Write `**` instead, such as `/docs/**` instead of `/docs/:path(.*)`, which matches the same paths, including `/docs`. A `**:path` does not match `/docs`. To match one segment, use a named parameter such as `/docs/:path`. If the rule is not in your configuration, a module or a `nitro:config` hook added it.',
      docs: false,
    },
    NUXT_B4037: {
      why: (p: { file: string }) => `The \`router.options\` file at \`${p.file}\` sets \`strict\`, which is only read from \`router.options.strict\` in \`nuxt.config\`.`,
      fix: 'Move `strict` to `router.options` in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B4038: {
      why: (p: { key: string, file: string }) => `\`definePageMeta\` sets \`${p.key}\` to a value that is only known at runtime (reading \`${p.file}\`). Route rules, prerendering and early 404 responses are set up when the app is built, so they cannot take it into account.`,
      fix: (p: { key: string }) => `Use only quoted strings in \`${p.key}\` and put it after any spread, or set it with the \`pages:extend\` hook.`,
      docs: false,
    },
    NUXT_B4041: {
      why: (p: { source: string, keys: string[] }) => `\`${p.source}\` sets ${p.keys.map(key => `\`${key}\``).join(', ')}, which the experimental router does not support.`,
      fix: 'Remove these options: add routes with the `pages:extend` hook, use `caseSensitive` instead of `sensitive` and `trailingSlash` instead of `strict` in `router.options` of `nuxt.config`, and parse the query in your components. Or set `experimental.experimentalRouter` to `false`.',
      docs: false,
    },
    NUXT_B4042: {
      why: (p: { file: string, keys: string[] }) => `\`definePageMeta()\` in \`${p.file}\` sets ${p.keys.map(key => `\`${key}\``).join(', ')} with a value that cannot be read at build time, so the experimental router ignores it.`,
      fix: 'Use a string literal, or set the route path with the `pages:extend` hook.',
      docs: false,
    },
    NUXT_B4039: {
      why: '`experimental.defaults.nuxtLink.trailingSlash` is ignored: the experimental router builds link paths with `router.options.trailingSlash`.',
      fix: 'Remove `experimental.defaults.nuxtLink.trailingSlash` and set `router.options.trailingSlash` in `nuxt.config`.',
      docs: false,
    },
  },
})
