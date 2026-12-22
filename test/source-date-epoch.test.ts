import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { join } from 'pathe'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { copyFixture } from './fixture-copy'
import { runsOnceInMatrix } from './matrix'
import { buildInProcess, parseData } from './utils'

describe.skipIf(!runsOnceInMatrix)('static build with `SOURCE_DATE_EPOCH`', () => {
  let publicDir: string

  beforeAll(async () => {
    const rootDir = fileURLToPath(copyFixture('minimal', 'source-date-epoch'))
    publicDir = join(rootDir, '.output/public')
    vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
    try {
      await buildInProcess(rootDir, { nitro: { static: true } })
    } finally {
      vi.unstubAllEnvs()
    }
  }, 240 * 1000)

  it('uses it for `prerenderedAt` in prerendered pages', async () => {
    const html = await readFile(join(publicDir, 'index.html'), 'utf-8')
    expect(parseData(html).script.prerenderedAt).toBe(1_700_000_000_000)
  })

  it('uses it for the app manifest timestamp', async () => {
    const latest = JSON.parse(await readFile(join(publicDir, '_nuxt/builds/latest.json'), 'utf-8'))
    expect(latest.timestamp).toBe(1_700_000_000_000)
  })
})
