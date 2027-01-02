import type { MockInstance } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface RuntimeFlags {
  dev?: boolean
  server?: boolean
  hot?: boolean
  test?: boolean
}

let warn: MockInstance<(...args: any[]) => void>
let error: MockInstance<(...args: any[]) => void>

// The reporter set is fixed when the module loads, so stub the flags first and reload per case.
function stubRuntimeFlags (flags: RuntimeFlags) {
  vi.resetModules()
  vi.stubGlobal('__TEST_DEV__', flags.dev ?? false)
  vi.stubGlobal('__TEST_SERVER__', flags.server ?? false)
  vi.stubGlobal('__TEST_HOT__', flags.hot ?? false)
  vi.stubGlobal('__TEST_TEST__', flags.test ?? false)
}

const warnings = () => warn.mock.calls.map(args => args.join(' ')).join('\n')

describe('runtime diagnostics reporters', () => {
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
    error.mockRestore()
    vi.unstubAllGlobals()
  })

  it('reports a server diagnostic without the nostics dev reporter', async () => {
    stubRuntimeFlags({ dev: true, server: true, hot: true })

    const { appDiagnostics } = await import('../src/app/diagnostics/core.ts')
    appDiagnostics.NUXT_E1014({ key: 'reporterTest', trace: '' })

    expect(warnings()).toContain('NUXT_E1014')
    // A regex literal, so the test project's `import.meta` transform leaves it alone.
    expect(warnings()).not.toMatch(/import\.meta\.hot\.send/)
  })

  it('does not add the dev reporter where there is no hot channel', async () => {
    stubRuntimeFlags({ dev: true, hot: false })

    const { reporters } = await import('../src/app/diagnostics/_shared.ts')

    expect(reporters).toHaveLength(1)
  })

  it('adds the dev reporter in the browser', async () => {
    stubRuntimeFlags({ dev: true, hot: true })

    const { reporters } = await import('../src/app/diagnostics/_shared.ts')

    expect(reporters).toHaveLength(2)
  })

  describe('production reporter', () => {
    it('logs the cause in test runs', async () => {
      stubRuntimeFlags({ dev: false, test: true })

      const { appDiagnostics } = await import('../src/app/diagnostics/core.ts')
      const cause = new Error('plugin failed')
      appDiagnostics.NUXT_E1005({ cause })

      expect(error).toHaveBeenCalledWith('[NUXT_E1005]', cause)
    })

    it('logs only the code in test runs without a cause', async () => {
      stubRuntimeFlags({ dev: false, test: true })

      const { appDiagnostics } = await import('../src/app/diagnostics/core.ts')
      appDiagnostics.NUXT_E1005()

      expect(error).toHaveBeenCalledWith('[NUXT_E1005]')
    })

    it('omits the cause in production', async () => {
      stubRuntimeFlags({ dev: false, test: false })

      const { appDiagnostics } = await import('../src/app/diagnostics/core.ts')
      appDiagnostics.NUXT_E1005({ cause: new Error('plugin failed') })

      expect(error).toHaveBeenCalledWith('[NUXT_E1005]')
    })
  })
})
