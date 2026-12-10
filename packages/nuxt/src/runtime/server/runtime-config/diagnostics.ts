import { createConsoleReporter, defineDiagnostics } from 'nostics'
import { ansiFormatter } from 'nostics/formatters/ansi'

import { describeIgnoredEnv, describeMismatch, fixIgnoredEnv, fixMismatch } from './messages'
import type { RuntimeConfigValueMismatch } from './messages'
import type { IgnoredRuntimeConfigEnv } from './schema'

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
      why: (p: IgnoredRuntimeConfigEnv) => describeIgnoredEnv(p),
      fix: (p: IgnoredRuntimeConfigEnv) => fixIgnoredEnv(p.path),
      docs: false,
    },
    NUXT_E8022: {
      why: (p: RuntimeConfigValueMismatch) => describeMismatch(p),
      fix: (p: RuntimeConfigValueMismatch) => fixMismatch(p.path),
      docs: false,
    },
    NUXT_E8024: {
      why: (p: { issues: string }) => `The app config does not match its schema:\n  - ${p.issues}`,
      fix: 'Set the listed values in an `app.config` file, or update the schema they are declared with in `nuxt.config`.',
      docs: false,
    },
  },
})
