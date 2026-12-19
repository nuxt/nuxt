import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { glob } from 'tinyglobby'
import { describe, expect, it, vi } from 'vitest'
import { extractCodes } from '../../../scripts/check-diagnostics-drift.ts'

// Build-time (NUXT_B) catalogs.
import { buildDiagnostics, bundlerDiagnostics, componentDiagnostics, configDiagnostics, headDiagnostics, pageDiagnostics, pluginDiagnostics } from '@nuxt/kit/internal'
// The B8xxx kit-api catalog is intentionally kit-internal, so reach for it directly.
import { kitDiagnostics } from '../../kit/src/diagnostics/kit-api.ts'

// Runtime (NUXT_E) catalogs.
import { appDiagnostics } from '../src/app/diagnostics/core.ts'
import { navigationDiagnostics } from '../src/app/diagnostics/navigation.ts'
import { dataDiagnostics } from '../src/app/diagnostics/data.ts'
import { renderDiagnostics } from '../src/app/diagnostics/render.ts'
import { manifestDiagnostics } from '../src/app/diagnostics/manifest.ts'
import { unheadDiagnostics } from '../src/app/diagnostics/head.ts'
import { stateDiagnostics } from '../src/app/diagnostics/state.ts'
import { agentToolDiagnostics } from '../src/app/diagnostics/agent-tools.ts'
import { serverDiagnostics } from '../../nitropack-server/src/runtime/diagnostics.ts'
import { nitroBuildDiagnostics } from '../../nitropack-server/src/diagnostics.ts'
import { nitroCompatServerDiagnostics } from '../../nitro-compat/src/runtime/diagnostics.ts'
import { nitroCompatBuildDiagnostics } from '../../nitro-compat/src/diagnostics.ts'
import { prerenderDiagnostics, rendererDiagnostics, streamingDevDiagnostics } from '../src/runtime/server/renderer/diagnostics.ts'
import { runtimeConfigDiagnostics } from '../src/runtime/server/runtime-config/diagnostics.ts'

// Schema and `nuxt/config` continue kit's B5xxx configuration range, so they have to be swept too.
import { schemaDiagnostics } from '../../schema/src/diagnostics.ts'
import { optionsDiagnostics } from '../src/config/diagnostics.ts'

// hoisted above the imports: `import.meta.dev` gates entries out of production builds, so without
// this the catalogs load without their development-only entries and the sweeps below go blind
vi.hoisted(() => {
  ;(globalThis as { __TEST_DEV__?: boolean }).__TEST_DEV__ = true
})

const catalogs = {
  buildDiagnostics,
  pluginDiagnostics,
  componentDiagnostics,
  pageDiagnostics,
  configDiagnostics,
  headDiagnostics,
  bundlerDiagnostics,
  kitDiagnostics,
  appDiagnostics,
  navigationDiagnostics,
  dataDiagnostics,
  renderDiagnostics,
  manifestDiagnostics,
  unheadDiagnostics,
  stateDiagnostics,
  agentToolDiagnostics,
  serverDiagnostics,
  nitroBuildDiagnostics,
  nitroCompatServerDiagnostics,
  nitroCompatBuildDiagnostics,
  rendererDiagnostics,
  streamingDevDiagnostics,
  runtimeConfigDiagnostics,
  prerenderDiagnostics,
  schemaDiagnostics,
  optionsDiagnostics,
}

/** Catalogs of the two resolvers of `nuxt.config`, which report the same problems with the same codes. */
const resolverCatalogs = ['schemaDiagnostics', 'optionsDiagnostics']

const packagesDir = fileURLToPath(new URL('../..', import.meta.url))

describe('diagnostics catalog', () => {
  it('loads the development-only entries the sweeps have to see', () => {
    // without the `__TEST_DEV__` flag above these come back empty or short, and the sweeps below go quiet
    expect(Object.keys(appDiagnostics).length).toBeGreaterThan(0)
    expect(Object.keys(streamingDevDiagnostics)).toContain('NUXT_E8020')
  })

  it('has no duplicate codes across every catalog', () => {
    // Codes live in separate defineDiagnostics() calls, so nothing but this
    // global sweep can catch two diagnostics sharing a code.
    const owners = new Map<string, string[]>()
    for (const [name, catalog] of Object.entries(catalogs)) {
      for (const code of Object.keys(catalog)) {
        owners.set(code, [...owners.get(code) || [], name])
      }
    }

    const duplicates = [...owners]
      .filter(([_code, names]) => names.length > 1 && !(names.length === 2 && names.every(name => resolverCatalogs.includes(name))))
      .map(([code, names]) => `${code} is defined in ${names.join(' and ')}`)

    expect(duplicates).toStrictEqual([])
  })

  it('gives the codes shared by `@nuxt/schema` and `nuxt/config` the same meaning', () => {
    const [schemaCodes, optionsCodes] = ['../../schema/src/diagnostics.ts', '../src/config/diagnostics.ts']
      .map(file => extractCodes({ [file]: readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf-8') }))
    const shared = [...schemaCodes!.keys()].filter(code => optionsCodes!.has(code))
    expect(shared.length).toBeGreaterThan(0)
    for (const code of shared) {
      expect(optionsCodes!.get(code)!.why, code).toBe(schemaCodes!.get(code)!.why)
    }
  })

  it.each(Object.entries(catalogs))('%s lists its codes in ascending order', (_name, catalog) => {
    // Gaps are fine; a code filed out of order is how two catalogs end up
    // claiming the same number without anyone noticing in review.
    const codes = Object.keys(catalog)
    expect(codes).toStrictEqual([...codes].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })))
  })

  it('sweeps every catalog defined in the repo', async () => {
    const files = await glob('*/src/**/*.ts', { cwd: packagesDir, absolute: true, ignore: ['**/node_modules/**'] })

    const defined = new Set<string>()
    for (const file of files) {
      const contents = readFileSync(file, 'utf-8')
      if (!contents.includes('defineDiagnostics(')) {
        continue
      }
      for (const match of contents.matchAll(/export const (\w+) =[\s\S]{0,120}?defineDiagnostics\(/g)) {
        defined.add(match[1]!)
      }
    }

    expect([...defined].filter(name => !(name in catalogs)).sort()).toStrictEqual([])
  })
})
