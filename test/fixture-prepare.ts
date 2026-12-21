import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { basename } from 'pathe'

import { glob } from 'tinyglobby'
import { exec } from 'tinyexec'

export const fixturesDir = fileURLToPath(new URL('./fixtures', import.meta.url))

// Built by their own global setup, whose output a concurrent `nuxt prepare` would wipe.
const SELF_BUILT_FIXTURES = new Set(['standalone-renderer', 'bench-renderer'])

export function getFixtureDirs () {
  return glob(['*'], {
    onlyDirectories: true,
    cwd: fixturesDir,
    absolute: true,
  })
}

async function prepareFixture (dir: string, retries = 2) {
  try {
    return await exec('pnpm', ['nuxt', 'prepare'], { nodeOptions: { cwd: dir }, throwOnError: true })
  } catch (error) {
    // `nuxt prepare` clears the build dir with a non-retrying recursive `fs.rm`,
    // which throws spurious ENOTEMPTY/ENOENT under parallel load on CI.
    const stderr = (error as { output?: { stderr?: string } }).output?.stderr ?? ''
    if (retries > 0 && /ENOTEMPTY|ENOENT/.test(stderr)) {
      return prepareFixture(dir, retries - 1)
    }
    throw error
  }
}

export async function prepareFixtures (dirs: string[]) {
  const queue = [...dirs]
  const workers = Array.from({ length: Math.min(availableParallelism(), 8) }, async () => {
    for (let dir = queue.shift(); dir; dir = queue.shift()) {
      await prepareFixture(dir)
    }
  })
  await Promise.all(workers)
}

let prepared: Promise<unknown> | undefined

export function ensureFixturesPrepared () {
  prepared ??= getFixtureDirs().then(dirs => prepareFixtures(dirs.filter(dir => !SELF_BUILT_FIXTURES.has(basename(dir)) && !existsSync(`${dir}/.nuxt/tsconfig.json`))))
  return prepared
}
