const SOURCE_DATE_EPOCH_RE = /^\d+$/

/**
 * The `SOURCE_DATE_EPOCH` (seconds, see https://reproducible-builds.org/specs/source-date-epoch/)
 * in milliseconds, which replaces the current time so that repeated prerenders of the same source
 * give the same output.
 */
export function resolveSourceDateEpoch (): number | undefined {
  const value = globalThis.process?.env?.SOURCE_DATE_EPOCH?.trim()
  if (!value || !SOURCE_DATE_EPOCH_RE.test(value)) {
    return
  }
  const timestamp = Number(value) * 1000
  return Number.isSafeInteger(timestamp) ? timestamp : undefined
}
