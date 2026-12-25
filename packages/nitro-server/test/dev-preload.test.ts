import { afterEach, expect, it, vi } from 'vitest'

vi.mock('nuxt/internal/renderer-config', () => { throw new Error('broken app') })

const globals = globalThis as { __nitro_vite_envs__?: unknown }

afterEach(() => { delete globals.__nitro_vite_envs__ })

it('forgets a failed module unless it has been evaluated again', async () => {
  const failed = { promise: Promise.reject(new Error('broken app')) }
  let reject!: (error: Error) => void
  const reloaded = { promise: new Promise<void>((_, _reject) => { reject = _reject }) }
  const loaded = { promise: Promise.resolve() }
  failed.promise.catch(() => {})
  const invalidateModule = vi.fn()
  globals.__nitro_vite_envs__ = {
    ssr: { runner: { evaluatedModules: { idToModuleMap: new Map(Object.entries({ failed, reloaded, loaded })), invalidateModule } } },
  }

  await import('../src/runtime/utils/dev-preload.ts')
  await vi.waitFor(() => expect(invalidateModule).toHaveBeenCalledWith(failed))

  reloaded.promise = Promise.resolve()
  reject(new Error('broken app'))
  await new Promise(resolve => setImmediate(resolve))
  expect(invalidateModule).toHaveBeenCalledTimes(1)
})
