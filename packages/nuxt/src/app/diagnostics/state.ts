import { defineDiagnostics, defineProdDiagnostics } from 'nostics'
import { docsBase, prodReporters, reporters } from './_shared'

/**
 * E7xxx
 * Payload / state / cookie runtime diagnostics.
 */
export const stateDiagnostics = !import.meta.dev
  ? /* #__PURE__ */ defineProdDiagnostics({ docsBase, reporters: prodReporters })
  : /* #__PURE__ */ defineDiagnostics({
      docsBase,
      reporters,
      codes: {
        NUXT_E7001: {
          why: (p: { url: string }) => `Payload URL must not include a hostname (received \`${p.url}\`).`,
          fix: 'Use a relative path (e.g. `/page`) instead of a full URL with hostname.',
        },
        NUXT_E7002: {
          why: (p: { url: string }) => `Cannot load payload \`${p.url}\`.`,
          fix: 'Ensure the payload file is generated and accessible; this may stem from a prerendering issue, server misconfiguration, or a network error.',
          docs: false,
        },
        NUXT_E7003: {
          why: (p: { url: string }) => `Failed to preload the payload for \`${p.url}\`.`,
          fix: 'This is usually a transient network error; the payload will be fetched on navigation instead.',
          docs: false,
        },
        NUXT_E7004: {
          why: '`definePayloadReviver` was not called from a plugin `unshift`ed to the beginning of the Nuxt plugins array.',
          fix: 'Move this call into a Nuxt plugin file and ensure the plugin is registered early in the plugin order.',
          docs: false,
        },
        NUXT_E7005: {
          why: (p: { name: string }) => `Cookie \`${p.name}\` was not set because it has already expired.`,
          fix: 'Update the `expires` or `maxAge` option to a future date.',
          docs: false,
        },
        NUXT_E7006: {
          why: (p: { name: string, previous: string, next: string }) => `Cookie \`${p.name}\` was previously set to \`${p.previous}\` and is being overridden to \`${p.next}\`, which may cause unexpected issues.`,
          fix: 'Avoid setting the same cookie from multiple places during SSR, or use a single `useCookie()` composable shared across components.',
          docs: false,
        },
        NUXT_E7007: {
          why: (p: { type: string }) => `\`useState\` init must be a function, but got \`${p.type}\`.`,
          fix: 'Wrap the initial value in a function: `useState(\'key\', () => value)` instead of `useState(\'key\', value)`.',
        },
        NUXT_E7008: {
          why: (p: { type: string }) => `\`callOnce\` \`fn\` must be a function, but got \`${p.type}\`.`,
          fix: 'Pass a function as the second argument: `callOnce(\'key\', () => { ... })`.',
        },
        NUXT_E7009: {
          why: (p: { key: string }) => `\`useState\` key must be a string (received \`${p.key}\`).`,
          fix: 'Pass a string key as the first argument to `useState()`, e.g. `useState(\'myKey\', () => initialValue)`.',
        },
        NUXT_E7010: {
          why: (p: { key: string }) => `\`callOnce\` key must be a string (received \`${p.key}\`).`,
          fix: 'Pass a string key as the first argument to `callOnce()`, e.g. `callOnce(\'myKey\', () => { ... })`.',
        },
        NUXT_E7011: {
          why: (p: { name: string, reason: string }) => `Cookie \`${p.name}\` could not be written: ${p.reason}.`,
          fix: 'Check the cookie name, the value returned by `encode`, and the attributes passed to `useCookie()`.',
        },
        NUXT_E7012: {
          why: (p: { name: string }) => `Cookie \`${p.name}\` was changed after SSR streaming had already sent the response headers, so it was not sent to the client.`,
          fix: 'Set the cookie in a plugin, route middleware, or the setup of a page or layout that no async component of your own wraps, which run before the headers are sent, or opt the route out of streaming with `routeRules: { \'/path\': { streaming: false } }`.',
          docs: false,
        },
        NUXT_E7013: {
          why: (p: { name: string }) => `A payload reducer or reviver is named \`${p.name}\`, which is reserved for a built-in type.`,
          fix: 'Remove it if the built-in support is enough, or use another name in both `definePayloadReducer` and `definePayloadReviver`.',
          docs: false,
        },
      },
    })
