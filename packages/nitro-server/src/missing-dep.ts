export interface NitroMissingDependency {
  name: string
  reason: string
  spec: string
  dev: boolean
}

// Nitro reports a missing dependency as a plain `Error`, so its message is the only handle on it.
const MISSING_DEP_RE = /^`(?<name>[^`]+)` is not installed\. It is required for (?<reason>.+?)\. Please add it to your (?<dev>dev )?dependencies \(e\.g\. `(?:[^`\s]+ )*(?<spec>[^`\s]+)`\)\./

export function parseNitroMissingDependency (error: unknown): NitroMissingDependency | undefined {
  if (!(error instanceof Error)) {
    return
  }
  const { groups } = MISSING_DEP_RE.exec(error.message) || {}
  if (!groups) {
    return
  }
  return { name: groups.name!, reason: groups.reason!, spec: groups.spec!, dev: !!groups.dev }
}
