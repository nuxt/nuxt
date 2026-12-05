import { existsSync } from 'node:fs'
import { resolve } from 'pathe'

import { distDir } from '../utils.ts'

export const compatDistDir: string = distDir

export function compatRuntimePath (name: string): string {
  const base = resolve(distDir, 'runtime/compat', name)
  for (const extension of ['.ts', '.mjs', '.js']) {
    if (existsSync(base + extension)) {
      return base + extension
    }
  }
  return base
}

export function getLegacyH3ShimPath (): string {
  return compatRuntimePath('h3-v1')
}

/** The h3 v1 helpers without the handler wrapper, which load none of Nitro's runtime. */
export function getLegacyAppH3ShimPath (): string {
  return compatRuntimePath('h3-v1-app')
}

export function getLegacyRuntimeConfigPath (): string {
  return compatRuntimePath('runtime-config')
}

/** The declaration the Nitro v2 specifiers that only carry types resolve to in the server tsconfig. */
export function getLegacyNitroTypesDeclaration (): string {
  const base = resolve(distDir, 'runtime/compat/nitro-v2-types')
  return existsSync(base + '.d.ts') ? base + '.d.ts' : base + '.ts'
}
