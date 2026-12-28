import process from 'node:process'
import { consola } from 'consola'
import { afterAll, vi } from 'vitest'

// Test files in these projects share a worker (`isolate: false`). A fresh module graph for each
// file keeps `vi.mock` and module-level state local to it, while dependencies stay loaded.
vi.resetModules()

const env = { ...process.env }
const beforeExitListeners = new Set(process.listeners('beforeExit'))
const { warn } = console

await import('./setup-env.ts')

afterAll(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()

  // builds leave the console and stdout wrapped by consola
  consola.restoreAll()
  console.warn = warn

  for (const key in process.env) {
    if (!(key in env)) { delete process.env[key] }
  }
  Object.assign(process.env, env)

  // `@nuxt/kit` adds a listener whenever it is evaluated, which would retain its module graph
  for (const listener of process.listeners('beforeExit')) {
    if (!beforeExitListeners.has(listener)) { process.off('beforeExit', listener) }
  }
})
