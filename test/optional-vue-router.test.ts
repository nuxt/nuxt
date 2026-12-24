import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { describe, expect, it } from 'vitest'

import { copyFixture, editFixture } from './fixture-copy'
import { runsOnceInMatrix } from './matrix'
import { buildInProcess } from './utils'

describe.skipIf(!runsOnceInMatrix)('an app without pages', () => {
  it('builds when `vue-router` is not installed', async () => {
    const rootDir = fileURLToPath(copyFixture('minimal', 'optional-vue-router'))
    editFixture(rootDir).write('app.vue', '<template><NuxtLayout><NuxtLink to="/about">about</NuxtLink></NuxtLayout></template>\n')

    const importers: string[] = []
    await buildInProcess(rootDir, {
      vite: {
        plugins: [{
          name: 'no-vue-router',
          enforce: 'pre',
          resolveId (id, importer) {
            if (/^vue-router(?:\/|$)/.test(id)) {
              importers.push(`${id} from ${importer}`)
            }
          },
        }],
      },
    })

    expect(importers).toEqual([])
    expect(await readFile(join(rootDir, '.output/server/index.mjs'), 'utf8')).toBeTruthy()
  }, 120 * 1000)
})
