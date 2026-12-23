import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TsdownPlugin } from 'tsdown'

export function failOnInvalidAnnotation (): TsdownPlugin {
  return {
    name: 'nuxt:fail-on-invalid-annotation',
    onLog (_level, log) {
      if (log.code === 'INVALID_ANNOTATION') {
        this.error(log.message)
      }
    },
  }
}

/**
 * Fails the build when a `publishConfig.imports` target is missing: publint checks the targets of
 * `exports`, but not those of `imports`. Add it to the config that emits the targets.
 */
export function checkImportTargets (packageDir: string): TsdownPlugin {
  return {
    name: 'nuxt:check-import-targets',
    writeBundle () {
      const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf-8'))
      const missing = collectTargets(pkg.publishConfig?.imports)
        .filter(target => target.startsWith('./') && !target.includes('*') && !existsSync(join(packageDir, target)))
      if (missing.length) {
        this.error(`\`publishConfig.imports\` of ${pkg.name} points at missing files:\n${missing.map(target => `  - ${target}`).join('\n')}`)
      }
    },
  }
}

function collectTargets (value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return value && typeof value === 'object' ? Object.values(value).flatMap(collectTargets) : []
}
