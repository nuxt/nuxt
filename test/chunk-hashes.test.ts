import { fileURLToPath } from 'node:url'
import { readdir } from 'node:fs/promises'
import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import { copyFixture } from './fixture-copy'
import { runsOnceInMatrix } from './matrix'
import { buildInProcess } from './utils'

describe.skipIf(!runsOnceInMatrix)('client chunk hashes', () => {
  it('do not depend on the build directory name', async () => {
    const rootDir = fileURLToPath(copyFixture('minimal-pages', 'chunk-hashes'))
    const builds: string[][] = []

    for (const buildDir of ['chunk-hashes-a', 'chunk-hashes-b']) {
      const outputDir = join(rootDir, `.output-${buildDir}`)
      await buildInProcess(rootDir, {
        buildDir: join(rootDir, buildDir),
        nitro: { output: { dir: outputDir } },
        vite: {
          $client: {
            build: {
              rolldownOptions: {
                output: {
                  chunkFileNames: '_nuxt/[name]-[hash].js',
                  entryFileNames: '_nuxt/[name]-[hash].js',
                },
              },
            },
          },
        },
      })
      const files = (await readdir(join(outputDir, 'public/_nuxt'))).filter(file => file.endsWith('.js')).sort()
      expect(files.some(file => /^entry-.+\.js$/.test(file))).toBe(true)
      builds.push(files)
    }

    expect(builds[0]).toEqual(builds[1])
  }, 240 * 1000)
})
