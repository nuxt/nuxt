import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterAll, expect, it, vi } from 'vitest'
import { join } from 'pathe'
import { buildDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt } from 'nuxt/schema'

import { checkPeerVersion } from '../src/core/peer-version.ts'
import pkg from '../package.json' with { type: 'json' }
import nitroCompatPkg from '../../nitro-compat/package.json' with { type: 'json' }
import nitroServerPkg from '../../nitro-server/package.json' with { type: 'json' }

const tmpDir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-peer-version-')))

afterAll(() => rm(tmpDir, { recursive: true, force: true }))

interface Manifest {
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

async function report (key: string, name: 'vue' | 'vue-router' | 'nitro' | 'nitropack', version: string, manifest?: Manifest) {
  const rootDir = join(tmpDir, key)
  await mkdir(join(rootDir, 'nuxt/dist/app'), { recursive: true })
  await mkdir(join(rootDir, 'nuxt/node_modules', name), { recursive: true })
  await writeFile(join(rootDir, 'nuxt/node_modules', name, 'package.json'), JSON.stringify({ name, version }))
  if (manifest) {
    await mkdir(join(rootDir, 'nuxt/node_modules/nuxt'), { recursive: true })
    await writeFile(join(rootDir, 'nuxt/node_modules/nuxt/package.json'), JSON.stringify({ name: 'nuxt', version: '5.0.0-0', ...manifest }))
  }
  const spy = vi.spyOn(buildDiagnostics, 'NUXT_B1023').mockImplementation(() => ({}) as any)
  try {
    await checkPeerVersion({ options: { rootDir, appDir: join(rootDir, 'nuxt/dist/app') } } as unknown as Nuxt, name)
    return spy.mock.calls
  } finally {
    spy.mockRestore()
  }
}

it.each([
  ['vue', pkg.peerDependencies.vue.replace(/^\^/, ''), false],
  ['vue', '3.6.0-beta.1', false],
  ['vue', '3.0.0', true],
  ['vue-router', pkg.peerDependencies['vue-router'].replace(/^\^/, ''), false],
  ['vue-router', '4.6.4', true],
] as const)('checks %s@%s against the supported range', async (name, version, warns) => {
  const calls = await report(join(name, version), name, version)

  expect(calls).toMatchObject(warns ? [[{ name, version, range: pkg.peerDependencies[name], installCommand: expect.stringContaining(name) }]] : [])
})

it.each([
  ['nitro', '3.0.26122300', false],
  ['nitro', '3.0.27010500', false],
  ['nitro', '3.1.0', false],
  ['nitro', '3.0.261221-rc', true],
  ['nitropack', '2.14.0', false],
  ['nitropack', '1.0.0', true],
] as const)('checks the Nitro runtime %s@%s against the range it builds with', async (name, version, warns) => {
  const range = name === 'nitro' ? '^3.0.26122300' : '^2.14.0'
  const manifest = name === 'nitro' ? { devDependencies: { nitro: range } } : { peerDependencies: { [name]: range } }
  const calls = await report(join('nitro-runtime', name, version), name, version, manifest)

  expect(calls).toMatchObject(warns ? [[{ name, version, range, installCommand: `npm i ${name}` }]] : [])
})

it.each([
  ['nitro', '^4.0.0'],
  ['nitropack', '^3.0.0'],
] as const)('reads the %s range the installed manifest declares', async (name, range) => {
  const manifest = name === 'nitro' ? { devDependencies: { nitro: range } } : { peerDependencies: { [name]: range } }
  const calls = await report(join('installed-manifest', name), name, name === 'nitro' ? '3.0.26122300' : '2.14.0', manifest)

  expect(calls).toMatchObject([[{ name, range, installCommand: `npm i ${name}` }]])
})

it('leaves the `nitro` peer unconstrained', () => {
  expect(pkg.peerDependencies.nitro).toBe('*')
  expect(nitroServerPkg.peerDependencies.nitro).toBe('*')
  expect(nitroCompatPkg.peerDependencies.nitro).toBe('*')
})

it.each(['nitro', 'nitropack'] as const)('skips %s while its range is a catalog specifier this workspace resolves at release', async (name) => {
  const catalog = name === 'nitro' ? pkg.devDependencies.nitro : pkg.peerDependencies[name]
  const manifest = name === 'nitro' ? { devDependencies: { nitro: catalog } } : { peerDependencies: { [name]: catalog } }
  const calls = await report(join('nitro-catalog', name), name, '0.0.1', manifest)

  expect(catalog).toMatch(/^catalog:/)
  expect(calls).toEqual([])
})
