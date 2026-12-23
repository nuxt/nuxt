import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { join } from 'pathe'
import { $fetch, useTestContext } from '@nuxt/test-utils/e2e'
import type { Nitro } from 'nitro/types'
import type { Nuxt } from 'nuxt/schema'

import { isDev, isNitropack, isWebpack, projectSuffix, runsOncePerEnvInMatrix } from './matrix'
import { copyFixture, editFixture } from './fixture-copy'
import { setupFixture } from './utils'

const runs = isDev && !isWebpack && !isNitropack && runsOncePerEnvInMatrix

const fixtureURL = runs
  ? copyFixture('dev-server-fs', `dev-server-auto-imports-${projectSuffix}`)
  : new URL('./fixtures/dev-server-fs/', import.meta.url)

if (runs) {
  const files: Record<string, string> = {
    'server/utils/greeting.ts': 'export const useGreeting = () => \'hello-v1\'',
    'server/utils/removable.ts': 'export const useRemovable = () => \'removable\'',
    'shared/utils/shared.ts': 'export const useSharedHelper = () => \'shared-v1\'',
    'server/types/info.ts': 'export interface ServerInfo { id: string }',
    'shared/types/shared.ts': 'export interface SharedInfo { name: string }',
    'server/api/auto-import.get.ts': [
      `import { defineEventHandler } from 'nitro/h3'`,
      'export default defineEventHandler(() => ({ greeting: useGreeting(), shared: useSharedHelper() }))',
    ].join('\n'),
    'server/api/late-import.get.ts': [
      `import { defineEventHandler } from 'nitro/h3'`,
      'export default defineEventHandler(() => ({ added: useAdded() }))',
    ].join('\n'),
    'server/api/via-imports.get.ts': [
      `import { defineEventHandler } from 'nitro/h3'`,
      `import * as serverImports from '#imports/server'`,
      'export default defineEventHandler(() => ({ keys: Object.keys(serverImports).sort(), greeting: serverImports.useGreeting?.() }))',
    ].join('\n'),
  }
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(new URL(`./${path.split('/').slice(0, -1).join('/')}/`, fixtureURL), { recursive: true })
    writeFileSync(new URL(`./${path}`, fixtureURL), contents + '\n')
  }
}

await setupFixture(fixtureURL, runs)

describe.skipIf(!runs)('dev server auto-imports watch', () => {
  const fixtureDir = fileURLToPath(fixtureURL)
  const fixture = editFixture(fixtureDir)
  const readBuildType = (file: string) => readFileSync(join(useTestContext().nuxt!.options.buildDir, file), 'utf8')
  const readServerType = (file: string) => {
    const nuxt = useTestContext().nuxt!
    return readFileSync(join(nuxt.options.typesDir || nuxt.options.buildDir, file), 'utf8')
  }
  const onReload = vi.fn()

  beforeAll(() => {
    const nitro = (useTestContext().nuxt as (Nuxt & { _nitro?: Nitro }) | undefined)?._nitro
    nitro?.hooks.hook('build:reload', onReload)
  })

  afterEach(async () => {
    fixture.restore()
    await expect.poll(
      () => $fetch<{ greeting: string, shared: string }>('/api/auto-import').catch(() => null),
      { timeout: 15_000 },
    ).toEqual({ greeting: 'hello-v1', shared: 'shared-v1' })
    await expect.poll(
      () => $fetch<{ keys: string[] }>('/api/via-imports').catch(() => null),
      { timeout: 15_000 },
    ).toMatchObject({ keys: expect.arrayContaining(['useGreeting', 'useRemovable', 'useSharedHelper']) })
    await expect.poll(
      () => $fetch<{ keys: string[] }>('/api/via-imports').then(r => r.keys).catch(() => null),
      { timeout: 15_000 },
    ).not.toContain('useAdded')
    onReload.mockClear()
  })

  it('injects newly added exports on `change` and updates generated types', async () => {
    await expect($fetch('/api/late-import')).rejects.toThrow()

    fixture.write('server/utils/greeting.ts', 'export const useGreeting = () => \'hello-v1\'\nexport const useAdded = () => \'added-value\'\n')

    await expect.poll(
      () => $fetch<{ added: string }>('/api/late-import').catch(() => null),
      { timeout: 15_000 },
    ).toEqual({ added: 'added-value' })

    expect(readServerType('types/server-globals.d.ts')).toContain('useAdded')
    expect(readServerType('types/server-imports.d.ts')).toContain('useAdded')
    expect(readServerType('types/app-server-imports.d.ts')).toContain('useAdded')

    fixture.write('shared/utils/shared.ts', 'export const useSharedHelper = () => \'shared-v1\'\nexport const useSharedAdded = () => \'shared-added\'\n')

    await expect.poll(
      () => $fetch<{ keys: string[] }>('/api/via-imports').then(r => r.keys).catch(() => []),
      { timeout: 15_000 },
    ).toContain('useSharedAdded')

    expect(readBuildType('types/shared-imports.d.ts')).toContain('useSharedAdded')
    expect(readServerType('types/server-globals.d.ts')).toContain('useSharedAdded')
  })

  it('updates `#imports/server` and types when an export is renamed', async () => {
    await expect($fetch<{ keys: string[] }>('/api/via-imports')).resolves.toMatchObject({
      keys: expect.arrayContaining(['useGreeting']),
    })

    fixture.write('server/utils/greeting.ts', 'export const useRenamedGreeting = () => \'renamed\'\n')

    await expect.poll(
      () => $fetch<{ keys: string[] }>('/api/via-imports').then(r => r.keys).catch(() => []),
      { timeout: 15_000 },
    ).toContain('useRenamedGreeting')

    const keys = (await $fetch<{ keys: string[] }>('/api/via-imports')).keys
    expect(keys).not.toContain('useGreeting')
    expect(readServerType('types/server-globals.d.ts')).toContain('useRenamedGreeting')
    expect(readServerType('types/server-globals.d.ts')).not.toContain('useGreeting')
    expect(readServerType('types/server-imports.d.ts')).toContain('useRenamedGreeting')
    expect(readServerType('types/app-server-imports.d.ts')).toContain('useRenamedGreeting')
  })

  it('invalidates cached consumers when a util file is added', async () => {
    await expect($fetch('/api/late-import')).rejects.toThrow()
    await expect($fetch<{ keys: string[] }>('/api/via-imports')).resolves.toMatchObject({
      keys: expect.arrayContaining(['useGreeting']),
    })

    fixture.write('server/utils/added.ts', 'export const useAdded = () => \'from-new-file\'\n')

    await expect.poll(
      () => $fetch<{ added: string }>('/api/late-import').catch(() => null),
      { timeout: 15_000 },
    ).toEqual({ added: 'from-new-file' })
    await expect.poll(
      () => $fetch<{ keys: string[] }>('/api/via-imports').then(r => r.keys).catch(() => []),
      { timeout: 15_000 },
    ).toContain('useAdded')

    expect(readServerType('types/server-globals.d.ts')).toContain('useAdded')
    expect(readServerType('types/server-imports.d.ts')).toContain('useAdded')
    expect(readServerType('types/app-server-imports.d.ts')).toContain('useAdded')
  })

  it('invalidates cached `#imports/server` consumers when a util file is unlinked', async () => {
    await expect($fetch<{ keys: string[] }>('/api/via-imports')).resolves.toMatchObject({
      keys: expect.arrayContaining(['useRemovable']),
    })

    fixture.remove('server/utils/removable.ts')

    await expect.poll(
      () => $fetch<{ keys: string[] }>('/api/via-imports').then(r => r.keys).catch(() => null),
      { timeout: 15_000 },
    ).not.toContain('useRemovable')

    expect(readServerType('types/server-globals.d.ts')).not.toContain('useRemovable')
    expect(readServerType('types/server-imports.d.ts')).not.toContain('useRemovable')
    expect(readServerType('types/app-server-imports.d.ts')).not.toContain('useRemovable')
  })

  it('does not reload Nitro on body-only or type-only edits', async () => {
    await expect($fetch('/api/auto-import')).resolves.toEqual({ greeting: 'hello-v1', shared: 'shared-v1' })
    onReload.mockClear()

    fixture.replace('server/utils/greeting.ts', 'hello-v1', 'hello-v2')
    await expect.poll(
      () => $fetch<{ greeting: string }>('/api/auto-import').then(r => r.greeting),
      { timeout: 15_000 },
    ).toBe('hello-v2')
    expect(onReload).not.toHaveBeenCalled()

    fixture.write('server/types/info.ts', 'export interface ServerInfo { id: string }\nexport interface AddedServerInfo { ok: boolean }\n')
    await expect.poll(
      () => readServerType('types/server-globals.d.ts'),
      { timeout: 15_000 },
    ).toContain('AddedServerInfo')
    expect(readServerType('types/server-imports.d.ts')).toContain('AddedServerInfo')
    expect(readServerType('types/app-server-imports.d.ts')).toContain('AddedServerInfo')
    expect(onReload).not.toHaveBeenCalled()

    fixture.write('shared/types/shared.ts', 'export interface SharedInfo { name: string }\nexport interface AddedSharedInfo { count: number }\n')
    await expect.poll(
      () => readBuildType('types/shared-imports.d.ts'),
      { timeout: 15_000 },
    ).toContain('AddedSharedInfo')
    expect(readServerType('types/server-globals.d.ts')).toContain('AddedSharedInfo')
    expect(onReload).not.toHaveBeenCalled()

    fixture.write('shared/types/decl.d.ts', 'export interface SharedDtsInfo { ok: boolean }\n')
    await expect.poll(
      () => readBuildType('types/shared-imports.d.ts'),
      { timeout: 15_000 },
    ).toContain('SharedDtsInfo')
    expect(readBuildType('imports.d.ts')).toContain('type SharedDtsInfo')
    await expect.poll(() => readServerType('types/server-globals.d.ts'), { timeout: 15_000 }).toContain('SharedDtsInfo')
    await expect.poll(() => readServerType('types/server-imports.d.ts'), { timeout: 15_000 }).toContain('type SharedDtsInfo')
    expect(onReload).not.toHaveBeenCalled()

    fixture.remove('shared/types/decl.d.ts')
    await expect.poll(
      () => readBuildType('types/shared-imports.d.ts'),
      { timeout: 15_000 },
    ).not.toContain('SharedDtsInfo')
    await expect.poll(() => readServerType('types/server-globals.d.ts'), { timeout: 15_000 }).not.toContain('SharedDtsInfo')
    expect(onReload).not.toHaveBeenCalled()
  })
})
