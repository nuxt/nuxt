import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterAll, expect, it, vi } from 'vitest'
import { join } from 'pathe'
import { buildDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt } from 'nuxt/schema'

import { checkPeerVersion } from '../src/core/peer-version.ts'
import pkg from '../package.json' with { type: 'json' }

const tmpDir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-peer-version-')))

afterAll(() => rm(tmpDir, { recursive: true, force: true }))

it.each([
  ['vue', pkg.peerDependencies.vue.replace(/^\^/, ''), false],
  ['vue', '3.6.0-beta.1', false],
  ['vue', '3.0.0', true],
  ['vue-router', pkg.peerDependencies['vue-router'].replace(/^\^/, ''), false],
  ['vue-router', '4.6.4', true],
] as const)('checks %s@%s against the supported range', async (name, version, warns) => {
  const rootDir = join(tmpDir, name, version)
  await mkdir(join(rootDir, 'nuxt/dist/app'), { recursive: true })
  await mkdir(join(rootDir, 'nuxt/node_modules', name), { recursive: true })
  await writeFile(join(rootDir, 'nuxt/node_modules', name, 'package.json'), JSON.stringify({ name, version }))
  const report = vi.spyOn(buildDiagnostics, 'NUXT_B1023').mockImplementation(() => ({}) as any)

  await checkPeerVersion({ options: { rootDir, appDir: join(rootDir, 'nuxt/dist/app') } } as unknown as Nuxt, name)

  expect(report.mock.calls).toMatchObject(warns ? [[{ name, version, range: pkg.peerDependencies[name], installCommand: expect.stringContaining(name) }]] : [])
  report.mockRestore()
})

it.each([
  ['nitro', '3.0.261103-rc', false],
  ['nitro', '3.0.261029-rc', true],
  ['nitropack', '2.14.0', false],
  ['nitropack', '1.0.0', true],
] as const)('checks the Nitro runtime %s@%s against the range it builds with', async (name, version, warns) => {
  const rootDir = join(tmpDir, 'nitro-runtime', name, version)
  await mkdir(join(rootDir, 'nuxt/dist/app'), { recursive: true })
  await mkdir(join(rootDir, 'nuxt/node_modules', name), { recursive: true })
  await writeFile(join(rootDir, 'nuxt/node_modules', name, 'package.json'), JSON.stringify({ name, version }))
  const report = vi.spyOn(buildDiagnostics, 'NUXT_B1023').mockImplementation(() => ({}) as any)
  const catalogRange = pkg.peerDependencies[name]
  const range = name === 'nitro' ? '^3.0.261103-rc' : '^2.14.0'
  pkg.peerDependencies[name] = range

  try {
    await checkPeerVersion({ options: { rootDir, appDir: join(rootDir, 'nuxt/dist/app') } } as unknown as Nuxt, name)

    // a project installs a Nitro runtime for its build, so the fix must not be a production dependency
    expect(report.mock.calls).toMatchObject(warns ? [[{ name, version, range, installCommand: `npm i -D ${name}` }]] : [])
  } finally {
    pkg.peerDependencies[name] = catalogRange
    report.mockRestore()
  }
})

it.each(['nitro', 'nitropack'] as const)('skips %s while its range is a catalog specifier this workspace resolves at release', async (name) => {
  const rootDir = join(tmpDir, 'nitro-catalog', name)
  await mkdir(join(rootDir, 'nuxt/dist/app'), { recursive: true })
  await mkdir(join(rootDir, 'nuxt/node_modules', name), { recursive: true })
  await writeFile(join(rootDir, 'nuxt/node_modules', name, 'package.json'), JSON.stringify({ name, version: '0.0.1' }))
  const report = vi.spyOn(buildDiagnostics, 'NUXT_B1023').mockImplementation(() => ({}) as any)

  await checkPeerVersion({ options: { rootDir, appDir: join(rootDir, 'nuxt/dist/app') } } as unknown as Nuxt, name)

  expect(pkg.peerDependencies[name]).toMatch(/^catalog:/)
  expect(report).not.toHaveBeenCalled()
  report.mockRestore()
})
