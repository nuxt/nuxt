import { createConsoleReporter, defineDiagnostics, defineProdDiagnostics } from 'nostics'
import { ansiFormatter } from 'nostics/formatters/ansi'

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
 * SSR rendering diagnostics, sharing the range with the server runtime that
 * hosts the renderer.
 */
const docsBase = (code: string): string =>
  `https://nuxt.com/docs/5.x/errors/${code.replace('NUXT_', '').toLowerCase()}`

export const rendererDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  // eslint-disable-next-line
  reporters: [/* #__PURE__ */ (createConsoleReporter(import.meta.dev && process.env.NODE_ENV !== 'test' ? { formatter: ansiFormatter(colors) } : undefined))] as const,
  codes: {
    NUXT_E8001: {
      why: (p: { path: string }) => `\`render:html\` mutated \`body\`/\`bodyAppend\` while streaming (\`${p.path}\`). These fields are silently dropped because the body is about to stream.`,
      fix: 'Use the `render:html:close` hook instead.',
      docs: false,
    },
    NUXT_E8002: {
      why: (p: { mutations: string, path: string }) => `SSR streaming committed the response before render completed (\`${p.path}\`). The following mutations did not reach the client and were dropped:\n  - ${p.mutations}`,
      fix: (p: { path: string }) => `Move the mutation into a plugin, route middleware, or the setup of a page or layout that no async component of your own wraps (which run before the shell is flushed), or opt this route out of streaming with \`routeRules: { '${p.path}': { streaming: false } }\` or the \`render:route\` hook.`,
      docs: false,
    },
    NUXT_E8004: {
      why: 'The server bundle is not available.',
      fix: 'Ensure the Nuxt build completed successfully and the server entry was emitted by your builder.',
      docs: false,
    },
    NUXT_E8006: {
      why: (p: { path: string, size: string, keys?: string }) => `The payload for \`${p.path}\` is ${p.size}, which will increase the page size and slow down hydration.${p.keys ? ` Largest payload keys:\n  - ${p.keys}` : ''}`,
      fix: 'Use the `pick` or `transform` options of `useAsyncData`/`useFetch` to strip out data the client does not need.',
      docs: false,
    },
    NUXT_E8007: {
      why: (p: { path: string, reasons: string }) => `\`${p.path}\` relies on client-side JavaScript, but \`features.noScripts: 'production'\` will strip scripts from this route in production:\n  - ${p.reasons}`,
      fix: 'Remove the client-side dependency from this route, or scope script stripping with the `noScripts` route rule instead of enabling it globally.',
    },
    NUXT_E8009: {
      why: (p: { path: string, what: string, cause: string }) => `A page error interrupted the stream for \`${p.path}\`, and ${p.what} also failed while rendering the error response.\n  ${p.cause}`,
      fix: 'Fix the page error first. If it keeps happening, report the failure below - the browser will show a blank or partial page instead of the error page.',
    },
    NUXT_E8025: {
      why: (p: { path: string, key?: string }) => `The payload for \`${p.path}\` contains a sparse array${p.key ? ` in \`${p.key}\`` : ''}, which cannot be sent to the client.`,
      fix: 'Give every index of the array a value, for example with `Array.from(array)` or `new Array(3).fill(null)`.',
    },
  },
})

/** Streaming diagnostics reported only in development. */
export const streamingDevDiagnostics = !import.meta.dev
  ? /* #__PURE__ */ defineProdDiagnostics({ docsBase })
  : /* #__PURE__ */ defineDiagnostics({
      docsBase,
      // eslint-disable-next-line
      reporters: [/* #__PURE__ */ (createConsoleReporter(process.env.NODE_ENV !== 'test' ? { formatter: ansiFormatter(colors) } : undefined))] as const,
      codes: {
        NUXT_E8020: {
          why: (p: { path: string, status: number, committed: number }) => `The render of \`${p.path}\` failed after the response started streaming, so the ${p.status} status the error would have carried did not reach the client. The response was already sent as ${p.committed}.`,
          fix: (p: { path: string }) => `Set the status before rendering (in route middleware, a server route, or a \`render:route\` hook that awaits the data), or opt this route out of streaming with \`routeRules: { '${p.path}': { streaming: false } }\`.`,
          docs: false,
        },
      },
    })

/** Diagnostics reported only while prerendering. */
export const prerenderDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  // eslint-disable-next-line
  reporters: [/* #__PURE__ */ (createConsoleReporter(import.meta.dev && process.env.NODE_ENV !== 'test' ? { formatter: ansiFormatter(colors) } : undefined))] as const,
  codes: {
    NUXT_E8015: {
      why: (p: { path: string, env: string }) => `\`${p.path}\` was read while prerendering, but it is required and \`${p.env}\` is not set.`,
      fix: 'Set the environment variable when prerendering, or make the value optional in its schema. The server will not start without it.',
      docs: false,
    },
    NUXT_E8018: {
      why: (p: { url: string, chain: string }) => `\`${p.url}\` was requested while it was already being prerendered (${p.chain}), so the request failed with \`508 Loop Detected\`.`,
      fix: 'Check for `useFetch` or `$fetch` calls that target the page being rendered, for example from a middleware or layout that runs on every page.',
      docs: false,
    },
    NUXT_E8019: {
      why: (p: { url: string, chain: string }) => `The island \`${p.url}\` was requested while it was already being prerendered (${p.chain}), so the request failed with \`508 Loop Detected\`.`,
      fix: 'Check for a server component that renders itself with the same props, directly or through another server component.',
      docs: false,
    },
  },
})
