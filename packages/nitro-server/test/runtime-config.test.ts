import { dirname, join } from 'pathe'
import { resolveModulePath } from 'exsolve'
import { rolldown } from 'rolldown'
import { describe, expect, it, vi } from 'vitest'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { runtimeConfigPlugin } from '../src/runtime-config.ts'

vi.mock('#nitro/virtual/runtime-config', () => ({ runtimeConfig: { apiSecret: '' } }))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({ default: { p: { apiSecret: 's' } }, strictPaths: ['apiSecret'], skipEnvPaths: ['app.buildId'], buildTimeValues: { 'app.buildId': 'build-id' } }))
vi.mock('#internal/nuxt/host', () => ({ createRuntimeConfig: vi.fn(() => () => ({})) }))

const RUNTIME_CONFIG = '/nuxt/nitro-server/dist/runtime/runtime-config'

async function bundle (code: string, strict?: boolean) {
  const build = await rolldown({
    input: 'entry',
    external: id => id === RUNTIME_CONFIG,
    plugins: [
      runtimeConfigPlugin(RUNTIME_CONFIG, { strict }),
      {
        name: 'virtual',
        resolveId: id => id === 'entry' || id === '#nitro/virtual/runtime-config' ? id : undefined,
        load: id => id === 'entry' ? code : id === '#nitro/virtual/runtime-config' ? 'export const runtimeConfig = {}' : undefined,
      },
    ],
  })
  try {
    const { output } = await build.generate({ format: 'esm' })
    return output[0].code
  } finally {
    await build.close()
  }
}

describe('runtimeConfigPlugin', () => {
  it('should replace nitro\'s runtime config implementation', async () => {
    const internal = join(dirname(resolveModulePath('nitro/runtime-config', { from: import.meta.url })), 'internal/runtime-config.mjs')
    const code = await bundle([
      `import { useRuntimeConfig as a } from 'nitro/runtime-config'`,
      `import { useRuntimeConfig as b } from ${JSON.stringify(internal)}`,
      `export { a, b }`,
    ].join('\n'), true)

    expect(code).toContain(`from "${RUNTIME_CONFIG}"`)
    expect(code).not.toContain('applyEnv')
    expect(code).not.toContain('#nitro/virtual/runtime-config')
  })

  it('should throw when nitro does not provide its runtime config', async () => {
    await withDiagnosticsAsync(async () => {
      const build = rolldown({
        input: `${RUNTIME_CONFIG}.mjs`,
        plugins: [
          runtimeConfigPlugin(RUNTIME_CONFIG),
          {
            name: 'virtual',
            resolveId: id => id === `${RUNTIME_CONFIG}.mjs` ? id : undefined,
            load: id => id === `${RUNTIME_CONFIG}.mjs` ? `export { runtimeConfig } from '#nitro/virtual/runtime-config'` : undefined,
          },
        ],
      }).then(build => build.generate({ format: 'esm' }))

      await expect(build).rejects.toThrow('NUXT_B9012')
    }, 'NUXT_B9012')
  })

  it('should not replace its own module when ids use windows separators', async () => {
    const id = 'C:\\nuxt\\nitro-server\\dist\\runtime\\runtime-config.mjs'
    const build = await rolldown({
      input: { entry: id },
      plugins: [
        runtimeConfigPlugin('C:/nuxt/nitro-server/dist/runtime/runtime-config'),
        {
          name: 'virtual',
          resolveId: source => source === id || source === '#nitro/virtual/runtime-config' ? source : undefined,
          load: source => source === id
            ? `import { runtimeConfig } from '#nitro/virtual/runtime-config'\nexport const useRuntimeConfig = () => runtimeConfig`
            : source === '#nitro/virtual/runtime-config' ? 'export const runtimeConfig = { windows: true }' : undefined,
        },
      ],
    })
    const { output } = await build.generate({ format: 'esm' }).finally(() => build.close())

    expect(output[0].code).toContain('windows: true')
  })

  it('should leave modules that only read the runtime config', async () => {
    const code = await bundle([
      `import { runtimeConfig } from '#nitro/virtual/runtime-config'`,
      `export const getBaseURL = () => runtimeConfig.app?.baseURL`,
    ].join('\n'))

    expect(code).toContain('getBaseURL')
    expect(code).not.toContain(RUNTIME_CONFIG)
  })

  it('should throw in strict mode when no implementation was replaced', async () => {
    await withDiagnosticsAsync(() => expect(bundle(`export const useRuntimeConfig = () => ({})`, true)).rejects.toThrow('NUXT_B9012'), 'NUXT_B9012')
  })
})

describe('useRuntimeConfig', () => {
  it('should create the runtime config of the host with the paths of the generated schema module', async () => {
    const { createRuntimeConfig } = await import('#internal/nuxt/host')
    await import('../src/runtime/runtime-config.ts')

    expect(createRuntimeConfig).toHaveBeenCalledWith({ apiSecret: '' }, { p: { apiSecret: 's' } }, ['apiSecret'], ['app.buildId'], { 'app.buildId': 'build-id' })
  })
})
