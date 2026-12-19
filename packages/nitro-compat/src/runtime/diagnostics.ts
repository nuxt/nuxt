import { createConsoleReporter, defineDiagnostics } from 'nostics'
import { ansiFormatter } from 'nostics/formatters/ansi'
import { docsVersion } from '#nuxt-compat/host'

const ansi = (open: number, close: number) => (s: string) => `\x1B[${open}m${s}\x1B[${close}m`
const colors = {
  red: ansi(31, 39),
  yellow: ansi(33, 39),
  cyan: ansi(36, 39),
  gray: ansi(90, 39),
  bold: ansi(1, 22),
  dim: ansi(2, 22),
}

/**
 * E8xxx
 * Nitro v2 compatibility runtime diagnostics, sharing the range with the Nitro server runtime
 * and the SSR renderer.
 */
const docsBase = (code: string): string =>
  `https://nuxt.com/docs/${docsVersion}/errors/${code.replace('NUXT_', '').toLowerCase()}`

export const nitroCompatServerDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  // eslint-disable-next-line
  reporters: [/* #__PURE__ */ (createConsoleReporter(import.meta.dev && process.env.NODE_ENV !== 'test' ? { formatter: ansiFormatter(colors) } : undefined))] as const,
  codes: {
    NUXT_E8008: {
      why: (p: { hook: string }) => `A Nitro v2 \`${p.hook}\` hook replaced \`response.body\`, which the compatibility layer cannot apply: the response has already been built by the time the hook runs.`,
      fix: 'Return the replacement body from the handler, or move the rewrite into a Nitro v3 `response` hook, which receives the `Response` and can return a new one.',
      docs: false,
    },
    NUXT_E8010: {
      why: (p: { hook: string }) => `A \`${p.hook}\` listener was registered, which is a Nitro v2 hook that Nitro v3 does not emit, and the compatibility layer is not bridging it for this app.`,
      fix: 'Use the Nitro v3 `response` hook, which receives the built `Response` and can return a new one.',
      docs: false,
    },
    NUXT_E8011: {
      why: (p: { hook: string }) => `A Nitro v2 \`${p.hook}\` hook read \`response.body\` for a streamed response, which the compatibility layer cannot provide: the body is already on the wire, so \`undefined\` was returned.`,
      fix: 'Read the body from the `Response` passed to the Nitro v3 `response` hook instead. For a page rendered with streaming, the `streaming: false` route rule also hands the hook the whole body. A body larger than 1 MiB, relayed from upstream, or slow to arrive is only available from the `response` hook.',
      docs: false,
    },
    NUXT_E8017: {
      why: (p: { plugin: string }) => `The Nitro v2 plugin \`${p.plugin}\` registered a \`close\` listener while prerendering, which does not run when prerendering ends on Nitro v3, so anything the listener writes or flushes (for example to \`useStorage('build:...')\`) is lost.`,
      fix: 'A module author can write the data as each route is prerendered (for example from a `render:html` listener, to `useStorage(\'build:...\')`) and read it back in a build-time hook such as `prerender:done`, instead of writing it on `close`. A listener that only releases resources loses nothing. Report it to the module author if the plugin is not your own.',
      docs: false,
    },
  },
})
