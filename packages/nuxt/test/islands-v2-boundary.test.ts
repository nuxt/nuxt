import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { glob } from 'tinyglobby'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const SHARED_SOURCES = [
  'packages/nuxt/src/app',
  'packages/nuxt/src/runtime',
  'packages/kit/src',
  'packages/nitro-server/src',
  'packages/nitro-v3-server/src',
  'packages/nitropack-server/src',
  'packages/nitro-compat/src',
  'packages/vite/src',
  'packages/vite-server/src',
  'packages/webpack/src',
  'packages/rspack/src',
  'packages/rsbuild/src',
].map(dir => `${dir}/**/*.{ts,mts,vue}`)
// The bridge the island handlers call to create the islands v2 render state,
// the renderer helper that preloads the islands v2 client runtime,
// and the Nitro v2 builder, which renders islands in process only with islands v2.
const ALLOWED_FILES = new Set([
  'packages/nuxt/src/runtime/server/renderer/island-render-state.ts',
  'packages/nuxt/src/runtime/server/renderer/island-modules.ts',
  'packages/nitropack-server/src/index.ts',
])
const ISLANDS_V2_RE = /islands-?v2/i

it('keeps islands v2 out of the app runtime, the server renderer, kit and the builders', async () => {
  const files = await glob(SHARED_SOURCES, { cwd: ROOT })
  expect(files.length).toBeGreaterThan(0)
  const offenders: string[] = []
  for (const file of files) {
    if (!ALLOWED_FILES.has(file) && ISLANDS_V2_RE.test(await readFile(`${ROOT}/${file}`, 'utf8'))) {
      offenders.push(file)
    }
  }
  expect(offenders).toEqual([])
})
