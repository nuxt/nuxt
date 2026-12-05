import { createConsoleReporter, defineDiagnostics } from 'nostics'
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
 * Server runtime config diagnostics, sharing the range with the SSR renderer.
 */
const docsBase = (code: string): string =>
  `https://nuxt.com/docs/5.x/errors/${code.replace('NUXT_', '').toLowerCase()}`

export const runtimeConfigDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  // eslint-disable-next-line
  reporters: [/* #__PURE__ */ (createConsoleReporter(import.meta.dev && process.env.NODE_ENV !== 'test' ? { formatter: ansiFormatter(colors) } : undefined))] as const,
  codes: {
    NUXT_E8014: {
      why: (p: { issues: string }) => `The runtime config does not match its schema:\n  - ${p.issues}`,
      fix: 'Set the listed environment variables to valid values, or update the schema or default value in `runtimeConfig` in `nuxt.config`.',
    },
    NUXT_E8021: {
      why: (p: { path: string, env: string, value: string, buildValue: string }) => `\`${p.env}\` is set to \`${p.value}\`, but \`${p.path}\` is set when the app is built (\`${p.buildValue}\`), so the variable is ignored.`,
      fix: 'Set the value when you build the app instead.',
      docs: false,
    },
    NUXT_E8022: {
      why: (p: { path: string, value: string, buildValue: string }) => `\`${p.path}\` is \`${p.value}\` in the runtime config, but the app is built with \`${p.buildValue}\`, so the runtime value is ignored.`,
      fix: (p: { path: string }) => p.path === 'app.baseURL'
        ? 'Set `app.baseURL`, or build with `NUXT_APP_BASE_URL`, or enable `experimental.runtimeBaseURL` to set the base on a running server.'
        : 'Remove it from `runtimeConfig`: the build sets this value.',
      docs: false,
    },
  },
})
