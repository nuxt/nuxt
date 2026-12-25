import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { snakeCase } from 'scule'
import { z } from 'zod'
import * as context from '../src/context.ts'
import { updateRuntimeConfig, useRuntimeConfig } from '../src/runtime-config.ts'
import { getBuildTimeRuntimeConfigPaths, getBuildTimeRuntimeConfigValues, resolveBuildTimestamp, resolveRuntimeConfig, resolveServerRuntimeConfig } from '../src/internal/runtime-config.ts'

const { mockKlona } = vi.hoisted(() => ({
  mockKlona: vi.fn(),
}))
vi.mock('klona', () => ({
  klona: mockKlona,
}))

const testCases: Array<{ description: string, runtimeConfig: Record<string, unknown>, env: Record<string, string>, expected: Record<string, unknown> }> = [
  {
    description:
      'should return runtime config with environment variables applied',
    runtimeConfig: {
      apiUrl: 'http://localhost',
      authUrl: 'http://auth.com',
    },
    env: {
      NUXT_API_URL: 'http://example.com',
    },
    expected: {
      apiUrl: 'http://example.com',
      authUrl: 'http://auth.com',
    },
  },
  {
    description:
      'should not expand placeholders or apply NITRO_ environment variables',
    runtimeConfig: {
      apiUrl: '{{BASE_URL}}/api',
      someUrl: '',
    },
    env: {
      BASE_URL: 'http://example1.com',
      NITRO_API_URL: 'http://example2.com',
      NUXT_SOME_URL: 'http://example3.com',
    },
    expected: {
      apiUrl: '{{BASE_URL}}/api',
      someUrl: 'http://example3.com',
    },
  },
]

const leaf = fc.oneof(fc.string(), fc.constantFrom('hello', '', 'http://x'))
const configKey = fc.constantFrom('apiUrl', 'auth', 'mail', 'port', 'a', 'nested')
const config = fc.letrec<{ value: unknown }>(tie => ({
  value: fc.oneof(
    { weight: 4, arbitrary: leaf },
    { weight: 1, arbitrary: fc.dictionary(configKey, tie('value'), { maxKeys: 3 }) },
  ),
})).value

function run (runtimeConfig: Record<string, unknown>, env: Record<string, string> = {}) {
  vi.unstubAllEnvs()
  vi.spyOn(context, 'useNuxt').mockReturnValue({ options: { runtimeConfig, future: { compatibilityVersion: 5 }, _runtimeConfigSchemas: [] } } as any)
  mockKlona.mockReturnValue(structuredClone(runtimeConfig))
  for (const [key, value] of Object.entries(env)) { vi.stubEnv(key, value) }
  return useRuntimeConfig()
}

function leafPaths (value: unknown, path: string[] = []): string[][] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) { return [path] }
  return Object.entries(value).flatMap(([key, child]) => leafPaths(child, [...path, key]))
}

describe('useRuntimeConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each(testCases)('$description', ({ runtimeConfig, env, expected }) => {
    expect(run(runtimeConfig, env)).toEqual(expected)
  })

  it('should cast environment variables with `destr` on versions of Nuxt without runtime config schemas', () => {
    const runtimeConfig = { name: '', port: 3000, session: { secure: true } }
    vi.spyOn(context, 'useNuxt').mockReturnValue({ options: { nitro: { runtimeConfig, experimental: {} } } } as any)
    mockKlona.mockReturnValue(structuredClone(runtimeConfig))
    vi.stubEnv('NUXT_NAME', '4848e0')
    vi.stubEnv('NUXT_PORT', 'abc')
    vi.stubEnv('NUXT_SESSION_SECURE', 'false')

    expect(useRuntimeConfig()).toEqual({ name: 4848, port: 'abc', session: { secure: false } })
  })

  it('should keep an object value when its env var is `null`', () => {
    const runtimeConfig = { app: { name: 'nuxt' } }
    vi.spyOn(context, 'useNuxt').mockReturnValue({ options: { nitro: { runtimeConfig, experimental: {} } } } as any)
    mockKlona.mockReturnValue(structuredClone(runtimeConfig))
    vi.stubEnv('NUXT_APP', 'null')
    vi.stubEnv('NUXT_APP_NAME', 'override')

    expect(useRuntimeConfig()).toEqual({ app: { name: 'override' } })
  })

  it('should only coerce values with a schema before `compatibilityVersion: 5`', () => {
    const runtimeConfig = { name: '', port: 3000, session: { secure: true, maxAge: 0 } }
    vi.spyOn(context, 'useNuxt').mockReturnValue({
      options: {
        nitro: { runtimeConfig, experimental: {} },
        future: { compatibilityVersion: 4 },
        _runtimeConfigSchemas: [{ path: ['session', 'maxAge'], node: 'i', required: false }, { path: ['token'], node: 's', required: true }],
      },
    } as any)
    mockKlona.mockImplementation(() => structuredClone(runtimeConfig))
    vi.stubEnv('NUXT_NAME', '4848e0')
    vi.stubEnv('NUXT_PORT', 'abc')
    vi.stubEnv('NUXT_SESSION_SECURE', 'false')
    vi.stubEnv('NUXT_SESSION_MAX_AGE', '1.5')

    expect(resolveRuntimeConfig(context.useNuxt())).toEqual({
      config: { name: 4848, port: 'abc', session: { secure: false, maxAge: 0 } },
      issues: [
        { path: 'token', env: 'NUXT_TOKEN', expected: 'string' },
        { path: 'session.maxAge', env: 'NUXT_SESSION_MAX_AGE', expected: 'integer', received: '1.5' },
      ],
    })

    vi.stubEnv('NUXT_SESSION_MAX_AGE', '60')
    expect(useRuntimeConfig().session).toEqual({ secure: false, maxAge: 60 })

    vi.stubEnv('NUXT_SESSION_MAX_AGE', '')
    vi.stubEnv('NUXT_SESSION', '{"secure":true,"maxAge":5}')
    expect(useRuntimeConfig().session).toEqual({ secure: false, maxAge: 5 })
  })

  it.each([
    [2, 4],
    [2, 5],
    [3, 4],
    [3, 5],
  ])('should apply every Nitro prefix and env expansion on Nuxt 4 with Nitro v%s and `compatibilityVersion: %s`', (nitroMajor, compatibilityVersion) => {
    const runtimeConfig = { apiUrl: '', url: '{{HOST}}/api', plain: '', session: { maxAge: 0, name: '', url: '{{HOST}}/session' }, nitro: { envPrefix: 'APP_' } }
    vi.spyOn(context, 'useNuxt').mockReturnValue({
      _version: '4.3.0',
      options: {
        _nitroMajor: nitroMajor,
        runtimeConfig,
        nitro: { runtimeConfig, experimental: { envExpansion: true } },
        future: { compatibilityVersion },
        _runtimeConfigSchemas: [
          { path: ['apiUrl'], node: 's', required: true },
          { path: ['url'], node: 's', required: false },
          { path: ['token'], node: 's', required: true },
          { path: ['session', 'maxAge'], node: 'i', required: false },
          { path: ['session', 'url'], node: 's', required: false },
        ],
      },
    } as any)
    mockKlona.mockImplementation(() => structuredClone(runtimeConfig))
    vi.stubEnv('HOST', 'example.com')
    vi.stubEnv('APP_API_URL', 'app')
    vi.stubEnv('NITRO_API_URL', 'nitro')
    vi.stubEnv('NUXT_API_URL', 'nuxt')
    vi.stubEnv('APP_TOKEN', '{{HOST}}')
    vi.stubEnv('APP_PLAIN', 'plain')
    vi.stubEnv('APP_SESSION_MAX_AGE', '60')
    vi.stubEnv('NITRO_SESSION_NAME', 'session')

    expect(resolveRuntimeConfig(context.useNuxt())).toEqual({
      config: {
        apiUrl: 'nitro',
        url: 'example.com/api',
        plain: 'plain',
        token: 'example.com',
        session: { maxAge: 60, name: 'session', url: 'example.com/session' },
        nitro: runtimeConfig.nitro,
      },
      issues: [],
    })
  })

  function resolveWithExpansion (runtimeConfig: Record<string, unknown>, node: Record<string, unknown>, env: Record<string, string>, compatibilityVersion = 4) {
    const key = Object.keys(runtimeConfig)[0]!
    vi.spyOn(context, 'useNuxt').mockReturnValue({
      _version: '4.3.0',
      options: {
        runtimeConfig,
        nitro: { runtimeConfig, experimental: { envExpansion: true } },
        future: { compatibilityVersion },
        _runtimeConfigSchemas: [{ path: [key], node, required: false }],
      },
    } as any)
    mockKlona.mockImplementation(() => structuredClone(runtimeConfig))
    for (const [name, value] of Object.entries(env)) { vi.stubEnv(name, value) }
    return resolveRuntimeConfig(context.useNuxt())
  }

  it('should expand strings within a JSON override after parsing it on Nuxt 4', () => {
    expect(resolveWithExpansion(
      { auth: { token: '', tags: [] } },
      { p: { token: 's', tags: { a: 's' } } },
      { NUXT_AUTH: '{"token":"{{TOKEN}}","tags":["{{TOKEN}}"]}', TOKEN: 'a"b\\c' },
    )).toEqual({ config: { auth: { token: 'a"b\\c', tags: ['{{TOKEN}}'] } }, issues: [] })
  })

  it('should expand defaults within a nullable object on Nuxt 4', () => {
    expect(resolveWithExpansion(
      { session: { url: '{{HOST}}/api', nested: { url: '{{HOST}}' }, tags: ['{{HOST}}'] } },
      { o: [{ p: { url: 's', nested: { p: { url: 's' } }, tags: { a: 's' } } }, 'z'] },
      { HOST: 'example.com' },
    )).toEqual({ config: { session: { url: 'example.com/api', nested: { url: 'example.com' }, tags: ['{{HOST}}'] } }, issues: [] })
  })

  it.each([
    ['a present object', { session: {} }, { p: { url: 's' }, d: { url: '{{HOST}}/api' } }, {}],
    ['a nested object', { session: { nested: {} } }, { p: { nested: { p: { url: 's' }, d: { url: '{{HOST}}/api' } } } }, {}],
    ['a nullable object set by an override', { session: null }, { o: [{ p: { url: 's' }, d: { url: '{{HOST}}/api' } }, 'z'] }, { NUXT_SESSION: '{}' }],
  ])('should expand schema defaults that fill %s on Nuxt 4', (_label, runtimeConfig, node, env) => {
    const original = structuredClone(node)
    const { config, issues } = resolveWithExpansion(runtimeConfig, node, { HOST: 'example.com', ...env })

    expect(config.session.nested ?? config.session).toEqual({ url: 'example.com/api' })
    expect(issues).toEqual([])
    expect(node).toEqual(original)
  })

  it.each([
    ['a string', 's', '["{{HOST}}"]', '["example.com"]'],
    ['a string', 's', '{ "url": "{{HOST}}" }', '{ "url": "example.com" }'],
    ['a string or an array', { o: ['s', { a: 's' }] }, '["{{HOST}}"]', '["example.com"]'],
    ['an array or a string', { o: [{ a: 's' }, 's'] }, '["{{HOST}}"]', ['{{HOST}}']],
    ['any value', '*', '{"url":"{{HOST}}"}', { url: '{{HOST}}' }],
    ['any value', '*', '"{{HOST}}"', 'example.com'],
  ])('should expand an override for %s (%j) by its schema on Nuxt 4: %s', (_label, node, override, expected) => {
    expect(resolveWithExpansion({ value: '' }, node as never, { NUXT_VALUE: override, HOST: 'example.com' }))
      .toEqual({ config: { value: expected }, issues: [] })
  })

  it.each([
    ['by the union member that is selected', [4, 5], { kind: 'array', value: [] }, { o: [
      { p: { kind: { e: ['array'] }, value: { a: 's' } } },
      { p: { kind: { e: ['string'] }, value: 's' } },
    ] }, { NUXT_SESSION_VALUE: '["{{HOST}}"]' }, { kind: 'array', value: ['{{HOST}}'] }],
    ['within JSON a placeholder is replaced with', [5], { url: '' }, { p: { url: 's' } }, { NUXT_SESSION: '{{SESSION}}', SESSION: '{"url":"{{HOST}}"}' }, { url: 'example.com' }],
    ['when an array member rejects the value', [4, 5], '', { o: [{ a: 'n' }, 's'] }, { NUXT_SESSION: '["{{HOST}}"]' }, '["example.com"]'],
    ['once when union members share a key', [4, 5], { url: '{{X}}' }, { o: [{ p: { url: 's' } }, { p: { url: 's', other: 's' } }] }, { X: '{{HOST}}' }, { url: '{{HOST}}' }],
  ])('should expand placeholders %s on Nuxt 4 with `compatibilityVersion` %j', (_label, compatibilityVersions, session, node, env, expected) => {
    for (const compatibilityVersion of compatibilityVersions) {
      expect(resolveWithExpansion({ session }, node, { HOST: 'example.com', ...env } as unknown as Record<string, string>, compatibilityVersion)).toEqual({ config: { session: expected }, issues: [] })
    }
  })

  it('should report the environment variable that was read on Nuxt 4', () => {
    const runtimeConfig = { port: 1, size: 1 }
    vi.spyOn(context, 'useNuxt').mockReturnValue({
      _version: '4.3.0',
      options: {
        runtimeConfig,
        future: { compatibilityVersion: 4 },
        _runtimeConfigSchemas: [{ path: ['port'], node: 'n', required: false }, { path: ['size'], node: 'n', required: false }],
      },
    } as any)
    mockKlona.mockImplementation(() => structuredClone(runtimeConfig))
    vi.stubEnv('NITRO_PORT', 'abc')
    vi.stubEnv('NUXT_SIZE', 'abc')

    expect(resolveRuntimeConfig(context.useNuxt()).issues).toMatchObject([
      { path: 'port', env: 'NITRO_PORT' },
      { path: 'size', env: 'NUXT_SIZE' },
    ])
  })

  it.each([2, 3])('should apply only `NUXT_` and no env expansion on Nuxt 5 with Nitro v%s', (nitroMajor) => {
    const runtimeConfig = { apiUrl: '', url: '{{HOST}}/api', nitro: { envPrefix: 'APP_', envExpansion: true } }
    vi.spyOn(context, 'useNuxt').mockReturnValue({
      _version: '5.0.0',
      options: {
        _nitroMajor: nitroMajor,
        runtimeConfig,
        nitro: { runtimeConfig, experimental: { envExpansion: true } },
        future: { compatibilityVersion: 5 },
        _runtimeConfigSchemas: [],
      },
    } as any)
    mockKlona.mockImplementation(() => structuredClone(runtimeConfig))
    vi.stubEnv('NITRO_API_URL', 'http://nitro.example')
    vi.stubEnv('APP_API_URL', 'http://app.example')
    vi.stubEnv('NUXT_API_URL', 'http://nuxt.example')
    vi.stubEnv('HOST', 'example.com')

    expect(useRuntimeConfig()).toEqual({
      apiUrl: 'http://nuxt.example',
      url: '{{HOST}}/api',
      nitro: runtimeConfig.nitro,
    })
  })
})

describe('values the build sets', () => {
  const config = () => ({ app: { baseURL: '/', buildAssetsDir: '/_nuxt/', buildId: 'build-id', cdnURL: '' } })

  function resolve (experimental: Record<string, unknown> = {}, schemas?: unknown[]) {
    vi.spyOn(context, 'useNuxt').mockReturnValue({ options: { nitro: { runtimeConfig: config(), experimental: {} }, experimental, future: { compatibilityVersion: schemas ? 5 : 4 }, ...schemas ? { _runtimeConfigSchemas: schemas } : {} } } as any)
    mockKlona.mockImplementation(() => structuredClone(config()))
    return useRuntimeConfig()
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('should ignore their environment variables without runtime config schemas', () => {
    vi.stubEnv('NUXT_APP_BUILD_ASSETS_DIR', '/assets/')
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other-build')
    vi.stubEnv('NUXT_APP_BASE_URL', '/base/')

    expect(resolve().app).toEqual({ baseURL: '/', buildAssetsDir: '/_nuxt/', buildId: 'build-id', cdnURL: '' })
  })

  it('should ignore their environment variables with runtime config schemas', () => {
    vi.stubEnv('NUXT_APP_BUILD_ASSETS_DIR', '/assets/')
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other-build')
    vi.stubEnv('NUXT_APP_BASE_URL', '/base/')

    expect(resolve({}, []).app).toEqual({ baseURL: '/', buildAssetsDir: '/_nuxt/', buildId: 'build-id', cdnURL: '' })
  })

  it('should apply the base URL from the environment with `experimental.runtimeBaseURL`', () => {
    vi.stubEnv('NUXT_APP_BUILD_ASSETS_DIR', '/assets/')
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other-build')
    vi.stubEnv('NUXT_APP_BASE_URL', '/base/')

    expect(resolve({ runtimeBaseURL: true }, []).app).toEqual({ baseURL: '/base/', buildAssetsDir: '/_nuxt/', buildId: 'build-id', cdnURL: '' })
  })

  it('should list the values the build sets, with the base URL only without `experimental.runtimeBaseURL`', () => {
    expect(getBuildTimeRuntimeConfigPaths({ options: { experimental: {} } } as any)).toEqual(['app.buildAssetsDir', 'app.buildId', 'app.baseURL'])
    expect(getBuildTimeRuntimeConfigPaths({ options: { experimental: { runtimeBaseURL: true } } } as any)).toEqual(['app.buildAssetsDir', 'app.buildId'])

    const options = { app: { baseURL: './', buildAssetsDir: '/_nuxt/' }, buildId: 'build-id', runtimeConfig: { app: { buildId: 'build-id' } }, experimental: {} }
    expect(getBuildTimeRuntimeConfigValues({ options } as any)).toEqual({
      'app.buildAssetsDir': '/_nuxt/',
      'app.buildId': 'build-id',
      'app.baseURL': '/',
    })
    expect(getBuildTimeRuntimeConfigValues({ options: { ...options, experimental: { runtimeBaseURL: true } } } as any)).toEqual({
      'app.buildAssetsDir': '/_nuxt/',
      'app.buildId': 'build-id',
    })
  })

  it('should keep them when they arrive in an object environment variable', () => {
    vi.stubEnv('NUXT_APP', '{"buildId":"other","buildAssetsDir":"/assets/","cdnURL":"https://cdn.example.com/"}')

    expect(resolve().app).toEqual({ baseURL: '/', buildAssetsDir: '/_nuxt/', buildId: 'build-id', cdnURL: 'https://cdn.example.com/' })
  })
})

describe('useRuntimeConfig env value coercion', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([
    { defaultValue: '', envValue: '', expected: '' },
    { defaultValue: '', envValue: '0', expected: '0' },
    { defaultValue: '', envValue: '4848e0', expected: '4848e0' },
    { defaultValue: '', envValue: '4.0', expected: '4.0' },
    { defaultValue: '', envValue: 'true', expected: 'true' },
    { defaultValue: '', envValue: 'null', expected: 'null' },
    { defaultValue: '', envValue: '"4848e0"', expected: '"4848e0"' },
    { defaultValue: '', envValue: undefined, expected: '' },
    { defaultValue: 3000, envValue: '8080', expected: 8080 },
    { defaultValue: 3000, envValue: '4.5', expected: 4.5 },
    { defaultValue: 3000, envValue: '', expected: 3000 },
    { defaultValue: 3000, envValue: 'abc', expected: 3000 },
    { defaultValue: true, envValue: 'false', expected: false },
    { defaultValue: true, envValue: '0', expected: false },
    { defaultValue: false, envValue: 'TRUE', expected: true },
    { defaultValue: false, envValue: 'on', expected: true },
    { defaultValue: true, envValue: 'flase', expected: true },
    { defaultValue: ['a'], envValue: '["b","c"]', expected: ['b', 'c'] },
    { defaultValue: ['a'], envValue: '[1]', expected: ['a'] },
    { defaultValue: { a: 1 }, envValue: '{"b":2}', expected: { a: 1, b: 2 } },
  ])('coerces $envValue to the type of $defaultValue', ({ defaultValue, envValue, expected }) => {
    expect(run({ myVar: defaultValue }, envValue === undefined ? {} : { NUXT_MY_VAR: envValue }).myVar).toEqual(expected)
  })

  it('should ignore custom `nitro.envPrefix` in Nuxt 5', () => {
    expect(run({ token: '', nitro: { envPrefix: 'APP_' } }, { APP_TOKEN: 'ignored', NUXT_TOKEN: 'secret' }).token).toBe('secret')
  })

  it('should apply nested environment variables over a JSON object', () => {
    const config = run({ session: { name: 'a', cookie: { secure: true } } }, {
      NUXT_SESSION: '{"name":"b"}',
      NUXT_SESSION_COOKIE_SECURE: 'false',
    })
    expect(config.session).toEqual({ name: 'b', cookie: { secure: false } })
  })

  it('should coerce to the type a schema declares', () => {
    const runtimeConfig = { port: '' }
    vi.spyOn(context, 'useNuxt').mockReturnValue({
      options: {
        nitro: { runtimeConfig, experimental: {} },
        future: { compatibilityVersion: 5 },
        _runtimeConfigSchemas: [{ path: ['port'], node: 'i', required: false }],
      },
    } as any)
    mockKlona.mockImplementation(() => structuredClone(runtimeConfig))
    vi.stubEnv('NUXT_PORT', '8080')
    expect(useRuntimeConfig().port).toBe(8080)

    vi.stubEnv('NUXT_PORT', '1.5')
    expect(useRuntimeConfig().port).toBe('')
  })
})

describe('useRuntimeConfig env application', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('should be the identity when no environment variable matches', () => {
    fc.assert(fc.property(fc.dictionary(configKey, config, { minKeys: 1, maxKeys: 3 }), (runtimeConfig) => {
      expect(run(runtimeConfig)).toEqual(runtimeConfig)
    }), { numRuns: 500 })
  })

  it('should override exactly the targeted leaf', () => {
    fc.assert(fc.property(fc.dictionary(configKey, config, { minKeys: 1, maxKeys: 3 }), fc.nat(), (runtimeConfig, index) => {
      const paths = leafPaths(runtimeConfig)
      fc.pre(paths.length > 0)
      const path = paths[index % paths.length]!
      const envKey = 'NUXT_' + snakeCase(path.join('_')).toUpperCase()

      const result = run(runtimeConfig, { [envKey]: 'sentinel-value' })

      let cursor: any = result
      for (const key of path.slice(0, -1)) { cursor = cursor[key] }
      expect(cursor[path.at(-1)!]).toBe('sentinel-value')

      for (const other of paths) {
        if (other.join('_') === path.join('_')) { continue }
        if (snakeCase(other.join('_')).toUpperCase() === snakeCase(path.join('_')).toUpperCase()) { continue }
        let expected: any = runtimeConfig
        let actual: any = result
        for (const key of other) {
          expected = expected?.[key]
          actual = actual?.[key]
        }
        expect(actual, `${other.join('.')} changed`).toEqual(expected)
      }
    }), { numRuns: 500 })
  })
})

describe('updateRuntimeConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function stubNuxt (nitro?: { options: Record<string, unknown>, updateConfig: (config: unknown) => void }, { schemas = true } = {}) {
    const nuxt = { options: { nitro: { runtimeConfig: { existing: 'value' } }, _runtimeConfigSchemas: schemas ? [] : undefined }, _nitro: nitro }
    vi.spyOn(context, 'useNuxt').mockReturnValue(nuxt as any)
    vi.spyOn(context, 'tryUseNuxt').mockReturnValue(nuxt as any)
    return nuxt
  }

  it('should merge into the nitro runtime config', () => {
    const nuxt = stubNuxt()

    updateRuntimeConfig({ example: { foo: 'bar' } })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', example: { foo: 'bar' } })
  })

  it('should update the nitro instance when there is one', () => {
    const updateConfig = vi.fn()
    const routeRules = { '/**': { ssr: true } }
    stubNuxt({
      options: {
        routeRules,
        runtimeConfig: { existing: 'nitro', example: { baz: 'qux' }, nitro: { envPrefix: 'NUXT_', routeRules } },
      },
      updateConfig,
    })

    updateRuntimeConfig({ example: { foo: 'bar' } })

    expect(updateConfig).toHaveBeenCalledWith({
      runtimeConfig: { existing: 'nitro', example: { foo: 'bar', baz: 'qux' }, nitro: { envPrefix: 'NUXT_', routeRules } },
    })
  })

  it('should register a schema, keeping configured values as its default', () => {
    const nuxt = stubNuxt()
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { apiKey: 'user' } } as any

    updateRuntimeConfig({ myModule: z.object({ apiKey: z.string(), retries: z.number().default(3) }) })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', myModule: { apiKey: 'user', retries: 3 } })
    expect(nuxt.options._runtimeConfigSchemas).toEqual([
      { path: ['myModule'], node: { p: { apiKey: 's', retries: 'n' } }, required: false, module: true },
    ])
  })

  it('should keep `null` schema defaults', () => {
    const updateConfig = vi.fn()
    const nuxt = stubNuxt({ options: { runtimeConfig: { myModule: { name: 'a' } } }, updateConfig })
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { name: 'a' } } as any

    updateRuntimeConfig({ myModule: { url: z.string().nullable().default(null) } })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', myModule: { name: 'a', url: null } })
    expect(updateConfig.mock.calls[0]![0].runtimeConfig).toEqual({ myModule: { name: 'a', url: null } })
  })

  it('should apply an array schema default when no value is configured', () => {
    const nuxt = stubNuxt()

    updateRuntimeConfig({ tags: z.array(z.string()).default(['a']) })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', tags: ['a'] })
  })

  it('should not duplicate an array value already in the runtime config', () => {
    const nuxt = stubNuxt()
    nuxt.options.nitro.runtimeConfig = { existing: 'value', tags: ['a'] } as any

    updateRuntimeConfig({ tags: z.array(z.string()).default(['a']) })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', tags: ['a'] })
  })

  it('should not duplicate an array value when updating the nitro instance', () => {
    const updateConfig = vi.fn()
    const nuxt = stubNuxt({ options: { runtimeConfig: { tags: ['a'] } }, updateConfig })
    nuxt.options.nitro.runtimeConfig = { existing: 'value', tags: ['a'] } as any

    updateRuntimeConfig({ tags: z.array(z.string()).default(['a']) })

    expect(updateConfig.mock.calls[0]![0].runtimeConfig).toEqual({ tags: ['a'] })
  })

  it('should not duplicate a nested array value already in the runtime config', () => {
    const nuxt = stubNuxt()
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { tags: ['a'] } } as any

    updateRuntimeConfig({ myModule: { tags: z.array(z.string()).default(['a']) } })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', myModule: { tags: ['a'] } })
  })

  it('should not duplicate an array value on versions of Nuxt without runtime config schemas', () => {
    const nuxt = stubNuxt(undefined, { schemas: false })
    nuxt.options.nitro.runtimeConfig = { existing: 'value', tags: ['a'] } as any

    updateRuntimeConfig({ tags: z.array(z.string()).default(['a']) })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', tags: ['a'] })
  })

  it('should keep keys the nitro runtime config adds at a schema path', () => {
    const updateConfig = vi.fn()
    const nuxt = stubNuxt({ options: { runtimeConfig: { existing: 'value', myModule: { endpoint: '/api' } } }, updateConfig })
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { host: 'example.com' } } as any

    updateRuntimeConfig({ myModule: z.object({ host: z.string().default('localhost') }) })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', myModule: { host: 'example.com' } })
    expect(updateConfig.mock.calls[0]![0].runtimeConfig).toEqual({ existing: 'value', myModule: { host: 'example.com', endpoint: '/api' } })
  })

  it('should replace an array at a schema path rather than concatenating it', () => {
    const updateConfig = vi.fn()
    const nuxt = stubNuxt({ options: { runtimeConfig: { existing: 'value', myModule: { tags: ['b'] } } }, updateConfig })
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { tags: ['a'] } } as any

    updateRuntimeConfig({ myModule: { tags: z.array(z.string()).default(['a']) } })

    expect(updateConfig.mock.calls[0]![0].runtimeConfig).toEqual({ existing: 'value', myModule: { tags: ['a'] } })
  })

  it('should not append an array schema default to a configured array', () => {
    const nuxt = stubNuxt()
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { tags: ['a'] } } as any

    updateRuntimeConfig({ myModule: z.object({ tags: z.array(z.string()).default(['a']) }) })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', myModule: { tags: ['a'] } })
  })

  it('should replace a schema with its default on versions of Nuxt without runtime config schemas', () => {
    const nuxt = stubNuxt(undefined, { schemas: false })
    nuxt.options.nitro.runtimeConfig = { existing: 'value', myModule: { retries: 5 } } as any

    updateRuntimeConfig({
      myModule: z.object({
        apiKey: z.string(),
        retries: z.number().default(3),
        timeout: z.number().optional(),
        db: z.object({ url: z.string() }),
      }),
      token: z.string(),
      region: z.string().optional(),
    })

    expect(nuxt.options.nitro.runtimeConfig).toEqual({ existing: 'value', myModule: { apiKey: '', retries: 5, db: { url: '' } }, token: '' })
    expect(nuxt.options._runtimeConfigSchemas).toBeUndefined()
  })

  it('should work without `nuxt.options.nitro`', () => {
    const nuxt = { options: { runtimeConfig: { existing: 'value' }, _runtimeConfigSchemas: [] } }
    vi.spyOn(context, 'useNuxt').mockReturnValue(nuxt as any)
    vi.spyOn(context, 'tryUseNuxt').mockReturnValue(nuxt as any)

    updateRuntimeConfig({ example: { foo: 'bar' } })

    expect(nuxt.options.runtimeConfig).toEqual({ existing: 'value', example: { foo: 'bar' } })
  })

  it('should not warn when nitro is not initialized yet', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    stubNuxt()

    updateRuntimeConfig({ example: { foo: 'bar' } })

    expect(warn).not.toHaveBeenCalled()
  })
})

describe('resolveBuildTimestamp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('should use the current time without SOURCE_DATE_EPOCH', () => {
    vi.stubEnv('SOURCE_DATE_EPOCH', undefined)
    vi.useFakeTimers({ now: 1_700_000_000_123 })
    expect(resolveBuildTimestamp({} as any)).toBe(1_700_000_000_123)
  })

  it('should use SOURCE_DATE_EPOCH in seconds', () => {
    vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
    expect(resolveBuildTimestamp({} as any)).toBe(1_700_000_000_000)
  })

  it.each(['', 'abc', '-1', '1.5', '1e9', '99999999999999999999'])('should ignore an invalid SOURCE_DATE_EPOCH %j', (value) => {
    vi.stubEnv('SOURCE_DATE_EPOCH', value)
    vi.useFakeTimers({ now: 1_700_000_000_123 })
    expect(resolveBuildTimestamp({} as any)).toBe(1_700_000_000_123)
  })

  it('should keep the timestamp a build already resolved', () => {
    vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
    expect(resolveBuildTimestamp({ _buildTimestamp: 42 } as any)).toBe(42)
  })
})

describe('resolveServerRuntimeConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should only restore null defaults, without adding keys the builder left out', () => {
    mockKlona.mockImplementation(value => structuredClone(value))
    const nuxtConfig = {
      count: null,
      overridden: null,
      tags: ['a'],
      nested: { url: null, onlyInNuxt: 'yes' },
      onlyInNuxt: { k: 1 },
      dropped: null,
    }
    const builderConfig = {
      count: '',
      overridden: 42,
      tags: ['a'],
      nested: { url: '', onlyInBuilder: 'nitro' },
      nitro: { openAPI: { route: '/_openapi.json' } },
    }

    expect(resolveServerRuntimeConfig(nuxtConfig, builderConfig)).toEqual({
      count: null,
      overridden: 42,
      tags: ['a'],
      nested: { url: null, onlyInBuilder: 'nitro' },
      dropped: null,
      nitro: { openAPI: { route: '/_openapi.json' } },
    })
  })

  it('should restore `null` within arrays the builder did not resize', () => {
    mockKlona.mockImplementation(value => structuredClone(value))

    expect(resolveServerRuntimeConfig(
      { list: [null, 'a', ''], ports: [{ port: null, tags: [null] }], resized: [null, 'a'], replaced: [null] },
      { list: ['', 'a', ''], ports: [{ port: '', tags: [''] }], resized: [''], replaced: ['b'] },
    )).toEqual({
      list: [null, 'a', ''],
      ports: [{ port: null, tags: [null] }],
      resized: [''],
      replaced: ['b'],
    })
  })
})
