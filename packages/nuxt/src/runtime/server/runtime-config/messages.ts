import type { IgnoredRuntimeConfigEnv } from './schema'

export interface RuntimeConfigValueMismatch {
  /** Dot-separated path of the value within the runtime config. */
  path: string
  /** The value the runtime config holds. */
  value: string
  /** The value the app was built with. */
  buildValue: string
}

/**
 * The text of the `NUXT_E8021` and `NUXT_E8022` warnings. It lives apart from the diagnostics
 * library so that a production server can print the warnings without bundling it.
 *
 * The fixes are constants rather than functions: a call in the catalog would keep the whole
 * catalog, and the diagnostics library with it, in a production server bundle.
 */
export const ignoredEnvFix = 'Set the value when you build the app instead.'

export const mismatchFix = 'Remove it from `runtimeConfig`: the build sets this value.'

export function describeIgnoredEnv (ignored: IgnoredRuntimeConfigEnv): string {
  return `\`${ignored.env}\` is set to \`${ignored.value}\`, but \`${ignored.path}\` is set when the app is built (\`${ignored.buildValue}\`), so the variable is ignored.`
}

export function fixIgnoredEnv (path: string): string {
  return path === 'app.baseURL'
    ? 'Build the app with the base URL, or enable `experimental.runtimeBaseURL` to set it on a running server.'
    : ignoredEnvFix
}

export function describeMismatch (mismatch: RuntimeConfigValueMismatch): string {
  return `\`${mismatch.path}\` is \`${mismatch.value}\` in the runtime config, but the app is built with \`${mismatch.buildValue}\`, so the runtime value is ignored.`
}

export function fixMismatch (path: string): string {
  return path === 'app.baseURL'
    ? 'Set `app.baseURL`, or build with `NUXT_APP_BASE_URL`, or enable `experimental.runtimeBaseURL` to set the base on a running server.'
    : mismatchFix
}
