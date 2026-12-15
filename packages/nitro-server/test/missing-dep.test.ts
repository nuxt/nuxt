import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { resolve } from 'pathe'
import { loadNuxt } from '@nuxt/kit'

const state = vi.hoisted(() => ({ error: undefined as Error | undefined }))

vi.mock('nitro/builder', async importOriginal => ({
  ...await importOriginal<typeof import('nitro/builder')>(),
  createNitro: () => Promise.reject(state.error),
}))

const { parseNitroMissingDependency } = await import('../src/missing-dep.ts')

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

const missingStorageDriver = () => new Error('`lru-cache` is not installed. It is required for the `lru-cache` storage driver. Please add it to your dependencies (e.g. `npx nypm add lru-cache@^11.2.6`).')
const missingDevDependency = () => new Error('`rolldown` is not installed. It is required for the `rolldown` builder. Please add it to your dev dependencies (e.g. `npx nypm add -D rolldown@^1.0.0`).')
const unreadableFromNodeModules = () => new Error('`lru-cache` cannot be resolved from `/project/node_modules/nuxt-og-image`, which is inside `node_modules`. It is required for the `lru-cache` storage driver. The package that configures Nitro with this `rootDir` must add `lru-cache@^11.2.6` to its own dependencies (or provide it with the `deps.paths` option).')

function loadWithCreateNitroError (error: Error) {
  state.error = error
  return loadNuxt({ cwd: fixtureDir, ready: true, overrides: { _nitroMajor: 3 } })
}

function silenceReporters () {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => {
    warn.mockRestore()
    error.mockRestore()
  })
}

describe('a missing dependency when Nitro is created', () => {
  it('fails with a diagnostic naming the package and the install command', async () => {
    silenceReporters()
    const cause = missingStorageDriver()

    await expect(loadWithCreateNitroError(cause)).rejects.toMatchObject({
      name: 'NUXT_B1039',
      message: '`lru-cache` is not installed, and Nitro needs it for the `lru-cache` storage driver.',
      fix: 'Run `pnpm add --ignore-workspace-root-check lru-cache@^11.2.6` to add `lru-cache` to your dependencies.',
      cause,
    })
  })

  it('installs a dev dependency as one', async () => {
    silenceReporters()

    await expect(loadWithCreateNitroError(missingDevDependency())).rejects.toMatchObject({
      message: '`rolldown` is not installed, and Nitro needs it for the `rolldown` builder.',
      fix: 'Run `pnpm add --ignore-workspace-root-check -D rolldown@^1.0.0` to add `rolldown` to your dependencies.',
    })
  })

  it('keeps every other failure as it was thrown', async () => {
    silenceReporters()
    const cause = new Error('Nitro could not resolve the entry')

    await expect(loadWithCreateNitroError(cause)).rejects.toBe(cause)
  })

  it('does not treat a library Nitro cannot reach from `node_modules` as this diagnostic', async () => {
    silenceReporters()
    const cause = unreadableFromNodeModules()

    expect(parseNitroMissingDependency(cause)).toBeUndefined()
    await expect(loadWithCreateNitroError(cause)).rejects.toBe(cause)
  })
})
