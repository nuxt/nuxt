import { describe, expect, it } from 'vitest'

import { ignoreAmbientTypeReExportImports } from '../src/internal/type-reexports.ts'

describe('ignoreAmbientTypeReExportImports', () => {
  it('ignores each ambient `import()` emitted alongside a type re-export', () => {
    const declarations = [
      '// for type re-export',
      'declare global {',
      '  // @ts-ignore',
      '  export type { Ref } from \'vue\'',
      '  import(\'vue\')',
      '  const ref: typeof import(\'vue\').ref',
      '}',
    ].join('\n')

    const result = ignoreAmbientTypeReExportImports(declarations)
    expect(result).toBe([
      '// for type re-export',
      'declare global {',
      '  // @ts-ignore',
      '  export type { Ref } from \'vue\'',
      '  // @ts-ignore',
      '  import(\'vue\')',
      '  const ref: typeof import(\'vue\').ref',
      '}',
    ].join('\n'))
    expect(ignoreAmbientTypeReExportImports(result)).toBe(result)
  })
})
