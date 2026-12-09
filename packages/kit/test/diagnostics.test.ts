import { describe, expect, it, vi } from 'vitest'

describe('diagnostics', () => {
  it('links to the docs of its own major version', async () => {
    vi.resetModules()
    vi.doMock('../package.json', () => ({ default: { version: '4.7.0' } }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { pageDiagnostics } = await import('../src/diagnostics/pages.ts')
    const diagnostic = pageDiagnostics.NUXT_B4025({ tag: 'NuxtLink', attribute: 'to', to: '/missing', file: 'app.vue' })

    expect(diagnostic.docs).toBe('https://nuxt.com/docs/4.x/errors/b4025')
  })
})

describe('`nuxt.schema` diagnostics', () => {
  it('report the parameters a Nuxt 4 host passes', async () => {
    const { configDiagnostics } = await import('../src/diagnostics/config.ts')
    const failure = { filePath: 'nuxt.schema.ts', error: 'boom', hint: 'Use Node.js 20 or later.', installCommand: 'pnpm add -D jiti' }
    const diagnostics = [
      configDiagnostics.NUXT_B5005({ filePath: 'nuxt.schema.ts', cause: new Error('boom') }),
      configDiagnostics.NUXT_B5009({ installCommand: 'pnpm add -D @parcel/watcher' }),
      configDiagnostics.NUXT_B5019({ filePath: 'nuxt.schema.ts', installCommand: 'pnpm add -D jiti', hint: 'Use Node.js 20 or later.' }),
      configDiagnostics.NUXT_B5036(failure),
      configDiagnostics.NUXT_B5037(failure),
    ]

    expect(diagnostics.map(diagnostic => diagnostic.code)).toStrictEqual(['NUXT_B5005', 'NUXT_B5009', 'NUXT_B5019', 'NUXT_B5036', 'NUXT_B5037'])
    for (const diagnostic of diagnostics) {
      expect(diagnostic.why).not.toContain('undefined')
      expect(diagnostic.fix).not.toContain('undefined')
    }
    expect(diagnostics[0]!.why).toContain('nuxt.schema.ts')
    expect(diagnostics[2]!.fix).toContain('pnpm add -D jiti')
    expect(diagnostics[4]!.fix).toContain('pnpm add -D jiti')
  })
})
