import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHooks } from 'hookable'
import { watch } from 'rollup'
import type { RollupWatcher } from 'rollup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Nitro } from 'nitropack/types'

import { reloadOnFirstBuildChanges } from '../src/first-build-changes.ts'

describe('reloadOnFirstBuildChanges', () => {
  let dir: string
  let input: string
  let watcher: RollupWatcher | undefined

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nuxt-first-build-'))
    input = join(dir, 'input.js')
    await writeFile(input, 'export default 1')
  })

  afterEach(async () => {
    await watcher?.close()
    await rm(dir, { recursive: true, force: true })
  })

  /** Runs the first build, calling `onLoaded` once the input is read and before the build ends. */
  async function firstBuild (onLoaded?: () => Promise<void>) {
    const hooks = createHooks() as unknown as Nitro['hooks']
    const reload = vi.fn()
    hooks.hook('rollup:reload', reload)
    const onBuilt = vi.fn()

    watcher = watch({
      input,
      output: { file: join(dir, 'output.js') },
      plugins: [reloadOnFirstBuildChanges({ hooks }), { name: 'loaded', transform: async () => { await onLoaded?.() } }],
    })
    hooks.hook('dev:reload', onBuilt)
    hooks.hook('dev:error', onBuilt)
    await new Promise<void>((resolve) => {
      watcher!.on('event', async (event) => {
        if (event.code === 'BUNDLE_END' || event.code === 'ERROR') {
          await (event.code === 'ERROR' ? hooks.callHook('dev:error', event.error) : hooks.callHook('dev:reload'))
          await event.result?.close()
          resolve()
        }
      })
    })
    return { reload, onBuilt }
  }

  it('reloads when a file changes after it is loaded', async () => {
    const { reload } = await firstBuild(() => writeFile(input, 'export default 22'))

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
  })

  it('reloads when a file changes during a build that fails', async () => {
    const { reload } = await firstBuild(async () => {
      await writeFile(input, 'export default 22')
      throw new Error('failed')
    })

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
  })

  it.each([
    ['succeeds', undefined],
    ['fails', new Error('failed')],
  ])('lets the dev server handle a build that %s before reloading', async (_, error) => {
    const { reload, onBuilt } = await firstBuild(async () => {
      await writeFile(input, 'export default 22')
      if (error) { throw error }
    })

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    expect(onBuilt).toHaveBeenCalledBefore(reload)
  })

  it('does not reload when no file changes', async () => {
    const { reload } = await firstBuild()

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(reload).not.toHaveBeenCalled()
  })
})
