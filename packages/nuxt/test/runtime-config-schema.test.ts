import fc from 'fast-check'
import { snakeCase } from 'scule'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import { getRuntimeConfigSchema } from '@nuxt/kit/internal'
import { withDiagnostics } from '../../../test/capture-console.ts'

import { applyRuntimeConfigSchema, formatRuntimeConfigIssues, toEnvKey } from '../src/runtime/server/runtime-config/schema'
import { createRuntimeConfig } from '../src/runtime/server/runtime-config'
import { runtimeConfigDiagnostics } from '../src/runtime/server/runtime-config/diagnostics'
import { guardMissingRuntimeConfig } from '../src/runtime/server/runtime-config/prerender'

function apply (config: Record<string, unknown>, schema: RuntimeConfigSchemaObject, env: Record<string, string> = {}, envExpansion = false) {
  const issues = applyRuntimeConfigSchema(config, schema, { env, prefix: 'NITRO_', altPrefix: 'NUXT_', envExpansion })
  return { config, issues }
}

describe('applyRuntimeConfigSchema', () => {
  it('should coerce environment variables to the type of their schema', () => {
    const { config, issues } = apply(
      { name: 'a', port: 3000, workers: 1, secure: true, empty: null, list: ['a'], mode: 'dev', any: '' },
      { p: { name: 's', port: 'n', workers: 'i', secure: 'b', empty: 'z', list: { a: 's' }, mode: { e: ['dev', 'prod'] }, any: '*' } },
      { NUXT_NAME: '0123', NUXT_PORT: '4.5', NUXT_WORKERS: '4', NUXT_SECURE: 'false', NUXT_EMPTY: 'null', NUXT_LIST: '["b"]', NUXT_MODE: 'prod', NUXT_ANY: '{"a":1}' },
    )
    expect(issues).toEqual([])
    expect(config).toEqual({ name: '0123', port: 4.5, workers: 4, secure: false, empty: null, list: ['b'], mode: 'prod', any: { a: 1 } })
  })

  it('should coerce environment variables for a `null` value to a string, or to `null`', () => {
    const runtimeConfig = { a: null, b: null, c: null }
    const { config, issues } = apply(runtimeConfig, getRuntimeConfigSchema(runtimeConfig), { NUXT_A: '123', NUXT_B: 'true', NUXT_C: 'null' })
    expect(issues).toEqual([])
    expect(config).toEqual({ a: '123', b: 'true', c: null })
  })

  it('should report values that cannot be coerced, keeping their defaults', () => {
    const { config, issues } = apply(
      { port: 3000, workers: 1, secure: true, list: ['a'] },
      { p: { port: 'n', workers: 'i', secure: 'b', list: { a: 's' } } },
      { NUXT_PORT: 'abc', NUXT_WORKERS: '1.5', NITRO_SECURE: 'flase', NUXT_LIST: '[1]' },
    )
    expect(config).toEqual({ port: 3000, workers: 1, secure: true, list: ['a'] })
    expect(issues).toEqual([
      { path: 'port', env: 'NUXT_PORT', expected: 'number', received: 'abc' },
      { path: 'workers', env: 'NUXT_WORKERS', expected: 'integer', received: '1.5' },
      { path: 'secure', env: 'NITRO_SECURE', expected: 'boolean', received: 'flase' },
      { path: 'list', env: 'NUXT_LIST', expected: 'array', received: [1] },
    ])
  })

  it('should keep the defaults of invalid values within a JSON object', () => {
    const { config, issues } = apply(
      { session: { name: 'a', maxAge: 1, cookie: { secure: true } } },
      { p: { session: { p: { name: 's', maxAge: 'n', cookie: { p: { secure: 'b' } }, pin: 'n' } } } },
      { NUXT_SESSION: '{"name":"b","maxAge":"invalid","cookie":"x","pin":"1234"}' },
    )
    expect(config.session).toEqual({ name: 'b', maxAge: 1, cookie: { secure: true } })
    expect(issues.map(issue => issue.path)).toEqual(['session.maxAge', 'session.cookie', 'session.pin'])
  })

  it('should keep the default when a JSON object and a nested variable are both invalid', () => {
    const { config, issues } = apply(
      { session: { maxAge: 1 } },
      { p: { session: { p: { maxAge: 'n' } } } },
      { NUXT_SESSION: '{"maxAge":"x"}', NUXT_SESSION_MAX_AGE: 'y' },
    )
    expect(config.session).toEqual({ maxAge: 1 })
    expect(issues).toEqual([{ path: 'session.maxAge', env: 'NUXT_SESSION_MAX_AGE', expected: 'number', received: 'y' }])
  })

  it('should treat an empty variable as unset for a value that cannot be empty', () => {
    const { config, issues } = apply({ port: 3000, name: 'a' }, { p: { port: 'n', name: 's' } }, { NUXT_PORT: '', NUXT_NAME: '' })
    expect(issues).toEqual([])
    expect(config).toEqual({ port: 3000, name: '' })
  })

  it('should prefer the `NITRO_` prefix', () => {
    expect(apply({ name: '' }, { p: { name: 's' } }, { NITRO_NAME: 'nitro', NUXT_NAME: 'nuxt' }).config.name).toBe('nitro')
  })

  it('should report a required value that is not provided', () => {
    const schema: RuntimeConfigSchemaObject = { p: { secret: 's', db: { p: { url: 's', pool: 'n' }, r: ['url'] } }, r: ['secret'] }
    expect(apply({ db: { pool: 5 } }, schema).issues).toEqual([
      { path: 'secret', env: 'NUXT_SECRET', expected: 'string' },
      { path: 'db.url', env: 'NUXT_DB_URL', expected: 'string' },
    ])
    expect(apply({}, schema, { NUXT_SECRET: 'x', NUXT_DB_URL: 'postgres://' })).toEqual({
      config: { secret: 'x', db: { url: 'postgres://' } },
      issues: [],
    })
  })

  it('should report a required string that only a fallback leaves empty', () => {
    const schema: RuntimeConfigSchemaObject = { p: { secret: 's', name: 's', mode: { e: ['', 'a'] }, auth: { p: { secret: 's' }, r: ['secret'] } }, r: ['secret', 'mode'] }
    const fallback = apply({ secret: '', name: '', mode: '', auth: { secret: 'x' } }, schema)
    expect(fallback.issues).toEqual([
      { path: 'secret', env: 'NUXT_SECRET', expected: 'string' },
    ])
    expect(fallback.config.secret).toBe('')

    const direct = apply({ secret: 'module', name: '', mode: '', auth: { secret: 'x' } }, schema, { NUXT_SECRET: '' })
    expect(direct.issues).toEqual([])
    expect(direct.config.secret).toBe('')

    const nested = apply({ secret: 'x', name: '', mode: 'a', auth: { secret: 'module' } }, schema, { NUXT_AUTH: '{"secret":""}' })
    expect(nested.issues).toEqual([])
    expect(nested.config.auth).toEqual({ secret: '' })

    expect(apply({ secret: 'x', name: '', mode: 'a', auth: { secret: 'y' } }, schema).issues).toEqual([])
  })

  it('should accept an empty value from a parent JSON variable under a nested override', () => {
    const schema: RuntimeConfigSchemaObject = { p: { session: { p: { cookie: { p: { secret: 's', domain: 's' }, r: ['secret'] } } } } }
    const { config, issues } = apply({ session: { cookie: { secret: 'module' } } }, schema, {
      NUXT_SESSION: '{"cookie":{"secret":""}}',
      NUXT_SESSION_COOKIE: '{"domain":"x"}',
    })
    expect(issues).toEqual([])
    expect(config.session).toEqual({ cookie: { secret: '', domain: 'x' } })
  })

  it('should keep an empty default that comes from the schema', () => {
    const db: RuntimeConfigSchemaObject = { p: { host: 's', token: 's' }, r: ['host', 'token'], d: { token: '' } }
    expect(apply({ db: { host: 'a' } }, { p: { db } }).issues).toEqual([])
    expect(apply({ db: { host: 'a' } }, { p: { db } }, { NUXT_DB: '{"host":"b"}' }).issues).toEqual([])
  })

  it('should leave out an optional object that is not provided', () => {
    const { config, issues } = apply({}, { p: { db: { p: { url: 's' }, r: ['url'] } } })
    expect(issues).toEqual([])
    expect(config).toEqual({})
  })

  it('should apply the defaults of an optional object that is provided', () => {
    const schema: RuntimeConfigSchemaObject = { p: { db: { p: { host: 's', port: 'n' }, r: ['host', 'port'], d: { port: 5432 } } } }
    expect(apply({}, schema)).toEqual({ config: {}, issues: [] })
    expect(apply({}, schema, { NUXT_DB_HOST: 'x' })).toEqual({ config: { db: { host: 'x', port: 5432 } }, issues: [] })
    expect(apply({}, schema, { NUXT_DB_HOST: 'x', NUXT_DB_PORT: '1' })).toEqual({ config: { db: { host: 'x', port: 1 } }, issues: [] })
    expect(apply({ db: { host: 'y' } }, schema)).toEqual({ config: { db: { host: 'y', port: 5432 } }, issues: [] })
  })

  it('should apply the defaults of the object member of a union', () => {
    const schema: RuntimeConfigSchemaObject = { p: { storage: { o: [{ e: [false] }, { p: { driver: 's', port: 'n' }, r: ['driver', 'port'], d: { port: 6379 } }] } } }
    expect(apply({}, schema, { NUXT_STORAGE_DRIVER: 'redis' })).toEqual({ config: { storage: { driver: 'redis', port: 6379 } }, issues: [] })
    expect(apply({ storage: false }, schema, { NUXT_STORAGE: '{"driver":"redis"}' })).toEqual({ config: { storage: { driver: 'redis', port: 6379 } }, issues: [] })
  })

  it('should report invalid variables within an optional object that is not provided', () => {
    expect(apply({}, { p: { db: { p: { pool: 'n' } } } }, { NUXT_DB_POOL: 'abc' })).toEqual({
      config: {},
      issues: [{ path: 'db.pool', env: 'NUXT_DB_POOL', expected: 'number', received: 'abc' }],
    })
  })

  it('should merge a JSON object over its default, then apply nested variables', () => {
    const { config } = apply(
      { session: { name: 'a', maxAge: 1, cookie: { secure: true } } },
      { p: { session: { p: { name: 's', maxAge: 'n', cookie: { p: { secure: 'b' } } } } } },
      { NUXT_SESSION: '{"name":"b"}', NUXT_SESSION_MAX_AGE: '60', NUXT_SESSION_COOKIE_SECURE: 'false' },
    )
    expect(config.session).toEqual({ name: 'b', maxAge: 60, cookie: { secure: false } })
  })

  it('should keep nested defaults when merging a JSON object', () => {
    const { config, issues } = apply(
      { session: { cookie: { name: 'a', secure: true } } },
      { p: { session: { p: { cookie: { p: { name: 's', secure: 'b' }, r: ['name', 'secure'] } } } } },
      { NUXT_SESSION: '{"cookie":{"name":"b"},"__proto__":{"polluted":true}}' },
    )
    expect(issues).toEqual([])
    expect(config.session).toEqual({ cookie: { name: 'b', secure: true } })
    expect(Object.getPrototypeOf(config.session)).toBe(Object.prototype)
  })

  it('should try each member of a union in order', () => {
    const schema: RuntimeConfigSchemaObject = { p: { feature: { o: ['b', { p: { option: 'b' } }] }, id: { o: ['n', 's'] } } }
    expect(apply({ feature: { option: true }, id: 1 }, schema, { NUXT_FEATURE: 'false', NUXT_ID: 'abc' })).toEqual({ config: { feature: false, id: 'abc' }, issues: [] })
    expect(apply({ feature: { option: true }, id: 1 }, schema, { NUXT_FEATURE_OPTION: 'false', NUXT_ID: '2' })).toEqual({ config: { feature: { option: false }, id: 2 }, issues: [] })
  })

  it('should merge a partial JSON object for a union over its default', () => {
    const schema: RuntimeConfigSchemaObject = { p: { feature: { o: ['b', { p: { option: 'b', name: 's' }, r: ['option', 'name'] }] } } }
    expect(apply({ feature: { option: true, name: 'a' } }, schema, { NUXT_FEATURE: '{"option":false}' })).toEqual({
      config: { feature: { option: false, name: 'a' } },
      issues: [],
    })
  })

  it('should apply variables to the member of a union that matches the default', () => {
    const schema: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { p: { driver: { e: ['fs'] }, base: 's' }, r: ['driver', 'base'] },
            { p: { driver: { e: ['redis'] }, port: 'n' }, r: ['driver', 'port'] },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: 'redis', port: 6379 } }, schema, { NUXT_STORAGE_PORT: '6380' })).toEqual({
      config: { storage: { driver: 'redis', port: 6380 } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs', base: '/data' } }, schema, { NUXT_STORAGE_DRIVER: 'redis', NUXT_STORAGE_PORT: '6380' })).toEqual({
      config: { storage: { driver: 'redis', base: '/data', port: 6380 } },
      issues: [],
    })
    expect(apply({}, schema, { NUXT_STORAGE_DRIVER: 'redis', NUXT_STORAGE_PORT: '6380' })).toEqual({
      config: { storage: { driver: 'redis', port: 6380 } },
      issues: [],
    })
    expect(apply({}, schema)).toEqual({ config: {}, issues: [] })
    expect(apply({ storage: { driver: 'fs', base: '/data' } }, schema, { NUXT_STORAGE_DRIVER: 'redis' })).toEqual({
      config: { storage: { driver: 'fs', base: '/data' } },
      issues: [{ path: 'storage.driver', env: 'NUXT_STORAGE_DRIVER', expected: '"fs"', received: 'redis' }],
    })
  })

  it('should apply variables when the default matches a non-object member of a union', () => {
    const schema: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ driver: 'fs' }] },
            { p: { driver: { e: ['redis'] }, port: 'n' }, r: ['driver', 'port'] },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: 'fs' } }, schema, { NUXT_STORAGE_DRIVER: 'redis', NUXT_STORAGE_PORT: '6380' })).toEqual({
      config: { storage: { driver: 'redis', port: 6380 } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs' } }, schema)).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs' } }, schema, { NUXT_STORAGE_DRIVER: 'fs' })).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs' } }, schema, { NUXT_STORAGE_DRIVER: 's3' })).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [
        { path: 'storage.driver', env: 'NUXT_STORAGE_DRIVER', expected: '"redis"', received: 's3' },
        { path: 'storage.port', env: 'NUXT_STORAGE_PORT', expected: 'number' },
      ],
    })
    expect(apply({}, schema, { NUXT_STORAGE: '{"driver":"fs"}' })).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [],
    })

    const withDefaults: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ driver: 'fs' }] },
            { p: { driver: { e: ['redis'] }, port: 'n' }, r: ['driver', 'port'], d: { port: 6379 } },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: 'fs' } }, withDefaults)).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs' } }, withDefaults, { NUXT_STORAGE_DRIVER: 'fs' })).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs' } }, withDefaults, { NUXT_STORAGE_DRIVER: 'redis' })).toEqual({
      config: { storage: { driver: 'redis', port: 6379 } },
      issues: [],
    })

    const nullablePort: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ driver: 'fs', port: null }] },
            { p: { driver: { e: ['redis'] }, port: { o: ['n', 'z'] } }, r: ['driver', 'port'], d: { port: 6379 } },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: 'fs', port: null } }, nullablePort, { NUXT_STORAGE_DRIVER: 'redis' })).toEqual({
      config: { storage: { driver: 'redis', port: null } },
      issues: [],
    })
    expect(apply({ storage: { driver: 'fs' } }, nullablePort, { NUXT_STORAGE_DRIVER: 'redis' })).toEqual({
      config: { storage: { driver: 'redis', port: 6379 } },
      issues: [],
    })

    const stringDriver: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ driver: 'fs' }] },
            { p: { driver: 's', port: 'n' }, r: ['driver', 'port'] },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: 'fs' } }, stringDriver, { NUXT_STORAGE_DRIVER: 'fs' })).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [],
    })

    const nested: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ connection: { port: 'local' } }] },
            { p: { connection: { p: { port: 'n' }, r: ['port'] } }, r: ['connection'] },
          ],
        },
      },
    }
    expect(apply({ storage: { connection: { port: 'local' } } }, nested, { NUXT_STORAGE_CONNECTION_PORT: '6380' })).toEqual({
      config: { storage: { connection: { port: 6380 } } },
      issues: [],
    })
    expect(apply({ storage: { connection: { port: 'local' } } }, nested)).toEqual({
      config: { storage: { connection: { port: 'local' } } },
      issues: [],
    })
    expect(apply({ storage: { connection: { port: 'local' } } }, nested, { NUXT_STORAGE_CONNECTION_PORT: 'local' })).toEqual({
      config: { storage: { connection: { port: 'local' } } },
      issues: [],
    })

    const nestedDefaults: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ connection: {} }, { connection: { port: null } }] },
            {
              p: {
                connection: {
                  o: [
                    { e: [false] },
                    { p: { host: 's', port: 'n' }, r: ['host', 'port'], d: { host: 'localhost', port: 6379 } },
                  ],
                },
              },
              r: ['connection'],
            },
          ],
        },
      },
    }
    expect(apply({ storage: { connection: {} } }, nestedDefaults, { NUXT_STORAGE_CONNECTION_PORT: '6379' })).toEqual({
      config: { storage: { connection: { host: 'localhost', port: 6379 } } },
      issues: [],
    })
    expect(apply({ storage: { connection: { port: null } } }, nestedDefaults, { NUXT_STORAGE_CONNECTION_PORT: '6379' })).toEqual({
      config: { storage: { connection: { host: 'localhost', port: 6379 } } },
      issues: [],
    })
    expect(apply({ storage: { connection: {} } }, nestedDefaults)).toEqual({
      config: { storage: { connection: {} } },
      issues: [],
    })
    expect(apply({ storage: { connection: { port: null } } }, nestedDefaults)).toEqual({
      config: { storage: { connection: { port: null } } },
      issues: [],
    })

    const booleanFlag: RuntimeConfigSchemaObject = {
      p: {
        feature: {
          o: [
            { e: [{ enabled: false }] },
            { p: { enabled: { e: [true] }, url: 's' }, r: ['enabled', 'url'] },
          ],
        },
      },
    }
    expect(apply({ feature: { enabled: false } }, booleanFlag, { NUXT_FEATURE_ENABLED: 'false' })).toEqual({
      config: { feature: { enabled: false } },
      issues: [],
    })
    expect(apply({ feature: { enabled: false } }, booleanFlag, { NUXT_FEATURE_ENABLED: 'other' })).toEqual({
      config: { feature: { enabled: false } },
      issues: [
        { path: 'feature.enabled', env: 'NUXT_FEATURE_ENABLED', expected: 'true', received: 'other' },
        { path: 'feature.url', env: 'NUXT_FEATURE_URL', expected: 'string' },
      ],
    })

    const expandable: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ driver: '{{DRIVER}}' }] },
            { p: { driver: { e: ['redis'] } }, r: ['driver'] },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: '{{DRIVER}}' } }, expandable, { DRIVER: 'redis' }, true)).toEqual({
      config: { storage: { driver: 'redis' } },
      issues: [],
    })
    expect(apply({ storage: { driver: '{{DRIVER}}' } }, expandable, {}, true)).toEqual({
      config: { storage: { driver: '{{DRIVER}}' } },
      issues: [],
    })

    const multiMember: RuntimeConfigSchemaObject = {
      p: {
        feature: {
          o: [
            { e: [{ driver: 'fs' }] },
            { p: { driver: { e: ['redis'] }, port: 'n' }, r: ['driver', 'port'] },
            { p: { driver: 's', group: { p: {} } }, r: ['driver', 'group'] },
          ],
        },
      },
    }
    expect(apply({ feature: { driver: 'fs' } }, multiMember, { NUXT_FEATURE_PORT: '6380' })).toEqual({
      config: { feature: { driver: 'fs' } },
      issues: [],
    })
    expect(apply({ feature: { driver: 'fs' } }, multiMember, { NUXT_FEATURE_DRIVER: 'other' })).toEqual({
      config: { feature: { driver: 'other', group: {} } },
      issues: [],
    })

    const multiMemberDefaults: RuntimeConfigSchemaObject = {
      p: {
        feature: {
          o: [
            { e: [{ mode: 'local' }] },
            { p: { port: 'n', host: 's' }, r: ['port', 'host'], d: { host: 'localhost', port: 6379 } },
            { p: { mode: 's', group: { p: {} } }, r: ['mode', 'group'] },
          ],
        },
      },
    }
    expect(apply({ feature: { mode: 'local' } }, multiMemberDefaults, { NUXT_FEATURE_PORT: '6379' })).toEqual({
      config: { feature: { mode: 'local', host: 'localhost', port: 6379 } },
      issues: [],
    })

    const disjoint: RuntimeConfigSchemaObject = {
      p: {
        storage: {
          o: [
            { e: [{ driver: 'fs' }] },
            { p: { driver: { e: ['redis'] }, port: 'n' }, r: ['driver', 'port'] },
            { p: { driver: { e: ['s3'] }, bucket: 's' }, r: ['driver', 'bucket'] },
          ],
        },
      },
    }
    expect(apply({ storage: { driver: 'fs' } }, disjoint, { NUXT_STORAGE_BUCKET: 'my-bucket' })).toEqual({
      config: { storage: { driver: 'fs' } },
      issues: [
        { path: 'storage.driver', env: 'NUXT_STORAGE_DRIVER', expected: '"redis"', received: 'fs' },
        { path: 'storage.port', env: 'NUXT_STORAGE_PORT', expected: 'number' },
      ],
    })
  })

  it('should report a default that does not match its schema', () => {
    expect(apply({ port: 'abc' }, { p: { port: 'n' } }).issues).toEqual([{ path: 'port', env: 'NUXT_PORT', expected: 'number', received: 'abc' }])
  })

  it('should leave keys without a schema untouched', () => {
    const { config } = apply({ nitro: { envPrefix: 'NUXT_' }, name: '' }, { p: { name: 's' } }, { NUXT_NITRO_ENV_PREFIX: 'X_' })
    expect(config.nitro).toEqual({ envPrefix: 'NUXT_' })
  })

  it('should expand variables in strings once', () => {
    const { config } = apply({ url: '{{HOST}}/api', other: '' }, { p: { url: 's', other: 's' } }, { HOST: 'https://{{X}}', X: 'x', NUXT_OTHER: '{{X}}' }, true)
    expect(config).toEqual({ url: 'https://{{X}}/api', other: 'x' })
  })

  it('should expand variables before checking them', () => {
    const schema: RuntimeConfigSchemaObject = { p: { port: 'n', mode: { e: ['dev', 'prod'] } } }
    expect(apply({ port: 3000, mode: '{{MODE}}' }, schema, { PORT: '8080', MODE: 'prod', NUXT_PORT: '{{PORT}}' }, true)).toEqual({
      config: { port: 8080, mode: 'prod' },
      issues: [],
    })
    const feature: RuntimeConfigSchemaObject = { p: { feature: { o: ['b', { p: { name: 's' } }] } } }
    expect(apply({ feature: true }, feature, { FLAG: 'false', NUXT_FEATURE: '{{FLAG}}' }, true).config).toEqual({ feature: false })
    expect(apply({ feature: true }, feature, { X: '{{Y}}', NUXT_FEATURE: '{"name":"{{X}}"}' }, true).config).toEqual({ feature: { name: '{{Y}}' } })
    expect(apply({ port: 3000, mode: 'dev' }, schema, { MODE: 'other', NUXT_MODE: '{{MODE}}' }, true).issues).toEqual([
      { path: 'mode', env: 'NUXT_MODE', expected: '"dev" | "prod"', received: 'other' },
    ])
  })
})

describe('formatRuntimeConfigIssues', () => {
  it('should only show received values for public runtime config', () => {
    expect(formatRuntimeConfigIssues([
      { path: 'public.port', env: 'NUXT_PUBLIC_PORT', expected: 'number', received: 'abc', public: true },
      { path: 'secret', env: 'NUXT_SECRET', expected: '"a" | "b"', received: 'hunter2' },
      { path: 'public.pin', env: 'NUXT_PUBLIC_PIN', expected: 'number', received: '1234' },
      { path: 'list', env: 'NUXT_LIST', expected: 'string[]', received: [1] },
      { path: 'options', env: 'NUXT_OPTIONS', expected: 'object', received: null },
      { path: 'token', env: 'NUXT_TOKEN', expected: 'string' },
    ])).toMatchInlineSnapshot(`
      "\`public.port\` (\`NUXT_PUBLIC_PORT\`) must be number, but received "abc".
        - \`secret\` (\`NUXT_SECRET\`) must be "a" | "b", but received a string.
        - \`public.pin\` (\`NUXT_PUBLIC_PIN\`) must be number, but received a string.
        - \`list\` (\`NUXT_LIST\`) must be string[], but received an array.
        - \`options\` (\`NUXT_OPTIONS\`) must be object, but received null.
        - \`token\` is required. Set \`NUXT_TOKEN\` or provide a default."
    `)
  })

  it('should mark issues within the public runtime config', () => {
    const { issues } = apply({ 'public.pin': 0, 'public': { port: 0 } }, { p: { 'public.pin': 'n', 'public': { p: { port: 'n' } } } }, { NUXT_PUBLIC_PIN: '1234x', NUXT_PUBLIC_PORT: 'abc' })
    expect(issues).toEqual([
      { path: 'public.pin', env: 'NUXT_PUBLIC_PIN', expected: 'number', received: '1234x' },
      { path: 'public.port', env: 'NUXT_PUBLIC_PORT', expected: 'number', received: 'abc', public: true },
    ])
  })
})

describe('guardMissingRuntimeConfig', () => {
  it('should throw when a missing required value is read', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schema: RuntimeConfigSchemaObject = {
      p: { cmsUrl: 's', title: 's', public: { o: [{ p: { token: 's', site: 's' }, r: ['token'] }, 's'] } },
      r: ['cmsUrl', 'title', 'public'],
    }
    const { config, issues } = apply({ title: 'a', public: { site: 'b' } }, schema)
    const guarded = guardMissingRuntimeConfig(config, schema, issues) as Record<string, any>

    expect(guarded.title).toBe('a')
    expect(guarded.public.site).toBe('b')
    expect('cmsUrl' in guarded).toBe(false)
    expect(JSON.stringify(guarded)).toBe('{"title":"a","public":{"site":"b"}}')
    expect(() => guarded.cmsUrl).toThrow('`cmsUrl` was read while prerendering, but it is required and `NUXT_CMS_URL` is not set.')
    expect(() => guarded.cmsUrl).toThrow('NUXT_CMS_URL')
    expect(() => guarded.public.token).toThrow('`public.token` was read while prerendering, but it is required and `NUXT_PUBLIC_TOKEN` is not set.')
    expect(log).toHaveBeenCalledTimes(2)

    guarded.cmsUrl = 'https://cms.example.com'
    expect(guarded.cmsUrl).toBe('https://cms.example.com')
    log.mockRestore()
  })

  it('should throw when a required string that is empty is read', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schema: RuntimeConfigSchemaObject = { p: { secret: 's', name: 's' }, r: ['secret'] }
    const { config, issues } = apply({ secret: '', name: 'a' }, schema)
    const guarded = guardMissingRuntimeConfig(config, schema, issues) as Record<string, any>

    expect(guarded.name).toBe('a')
    expect('secret' in guarded).toBe(false)
    expect(JSON.stringify(guarded)).toBe('{"name":"a"}')
    expect(() => guarded.secret).toThrow('`secret` was read while prerendering, but it is required and `NUXT_SECRET` is not set.')
    log.mockRestore()
  })

  it('should only treat an empty value as missing when its schema rejects it', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schema: RuntimeConfigSchemaObject = { p: { auth: { p: { mode: { e: ['', 'a'] }, secret: 's' }, r: ['mode', 'secret'] } } }
    const { config, issues } = apply({ auth: {} }, schema)
    expect(issues.map(issue => issue.path)).toEqual(['auth.mode', 'auth.secret'])
    const guarded = guardMissingRuntimeConfig(config, schema, issues) as Record<string, any>

    guarded.auth.mode = ''
    expect(guarded.auth.mode).toBe('')
    guarded.auth.secret = ''
    expect(() => guarded.auth.secret).toThrow('`auth.secret` was read while prerendering, but it is required and `NUXT_AUTH_SECRET` is not set.')
    log.mockRestore()
  })

  it('should accept an empty value for dotted keys and string unions', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schema: RuntimeConfigSchemaObject = { p: { 'auth.mode': { e: ['', 'a'] }, 'nullable': { o: ['s', 'z'] }, 'secret': 's' }, r: ['auth.mode', 'nullable', 'secret'] }
    const { config, issues } = apply({}, schema)
    const guarded = guardMissingRuntimeConfig(config, schema, issues) as Record<string, any>

    guarded['auth.mode'] = ''
    guarded.nullable = ''
    guarded.secret = ''
    expect(guarded['auth.mode']).toBe('')
    expect(guarded.nullable).toBe('')
    expect(() => guarded.secret).toThrow('`secret` was read while prerendering')
    log.mockRestore()
  })

  it('should guard an empty string when another union member expects an object there', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const schema: RuntimeConfigSchemaObject = {
      p: { auth: { o: [{ p: { secret: 's' }, r: ['secret'] }, { p: { secret: { p: { value: 's' } } }, r: ['secret'] }] } },
    }
    const { config, issues } = apply({ auth: { secret: '' } }, schema)
    expect(issues).toEqual([{ path: 'auth.secret', env: 'NUXT_AUTH_SECRET', expected: 'string' }])

    const guarded = guardMissingRuntimeConfig(config, schema, issues) as Record<string, any>
    expect(() => guarded.auth.secret).toThrow('`auth.secret` was read while prerendering')
    log.mockRestore()
  })

  it('should only throw when a missing value shared by union members is read', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const credentials: RuntimeConfigSchemaObject = { p: { secret: 's' }, r: ['secret'] }
    const schema: RuntimeConfigSchemaObject = {
      p: { auth: { o: [{ p: { credentials }, r: ['credentials'] }, { p: { credentials, other: 's' }, r: ['credentials', 'other'] }] } },
    }
    const { config, issues } = apply({ auth: { credentials: {} } }, schema)
    expect(issues.map(issue => issue.path)).toEqual(['auth.credentials.secret'])

    const guarded = guardMissingRuntimeConfig(config, schema, issues) as Record<string, any>
    expect(log).not.toHaveBeenCalled()
    expect(() => guarded.auth.credentials.secret).toThrow('`auth.credentials.secret` was read while prerendering')
    log.mockRestore()
  })
})

describe('createRuntimeConfig', () => {
  beforeEach(() => {
    // the diagnostics library is only bundled when a warning can be reported in development
    vi.stubGlobal('__TEST_DEV__', true)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('should apply the environment to the runtime config once', () => {
    vi.stubEnv('NUXT_SECURE', 'false')
    const config = { secure: true, nitro: { envPrefix: 'NUXT_' } }
    const useRuntimeConfig = createRuntimeConfig(config, { p: { secure: 'b' } })

    expect(useRuntimeConfig()).toBe(config)
    expect(config).toEqual({ secure: false, nitro: { envPrefix: 'NUXT_' } })

    vi.stubEnv('NUXT_SECURE', 'true')
    expect(useRuntimeConfig().secure).toBe(false)
  })

  it('should use the prefix from the runtime config', () => {
    vi.stubEnv('APP_NAME', 'custom')
    vi.stubEnv('NUXT_NAME', 'nuxt')
    expect(createRuntimeConfig({ name: '', nitro: { envPrefix: 'APP_' } }, { p: { name: 's' } })().name).toBe('custom')
    expect(createRuntimeConfig({ name: '' }, { p: { name: 's' } })().name).toBe('nuxt')
  })

  it('should throw on every call when the runtime config does not match its schema', () => {
    vi.stubEnv('NUXT_PORT', 'abc')
    const useRuntimeConfig = createRuntimeConfig({ port: 3000 }, { p: { port: 'n' } })

    withDiagnostics(() => {
      expect(() => useRuntimeConfig()).toThrow('`port` (`NUXT_PORT`) must be number')
      expect(() => useRuntimeConfig()).toThrow('`port` (`NUXT_PORT`) must be number')
    }, 'NUXT_E8014')
  })

  it('should assign an explicitly empty environment value', () => {
    vi.stubEnv('NUXT_SECRET', '')
    vi.stubEnv('NUXT_PUBLIC_TOKEN', '')
    const config = { secret: 'module', public: { token: 'module' } }
    const useRuntimeConfig = createRuntimeConfig(config, { p: { secret: 's', public: { p: { token: 's' }, r: ['token'] } }, r: ['secret'] })

    const resolved = useRuntimeConfig()
    expect(resolved.secret).toBe('')
    expect(JSON.stringify(resolved.public)).toBe('{"token":""}')
  })

  it('should ignore an environment variable for a value the build sets', () => {
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)
    const config = { app: { buildId: 'build-id' } }

    const useRuntimeConfig = createRuntimeConfig(config, { p: { app: { p: { buildId: 's' } } } }, undefined, ['app.buildId'])

    expect(useRuntimeConfig().app.buildId).toBe('build-id')
    expect(report).toHaveBeenCalledWith({ path: 'app.buildId', env: 'NUXT_APP_BUILD_ID', value: 'other', buildValue: 'build-id' })
  })

  it('should not report an ignored environment variable that matches the built value', () => {
    vi.stubEnv('NUXT_APP_BUILD_ID', 'build-id')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)

    createRuntimeConfig({ app: { buildId: 'build-id' } }, { p: { app: { p: { buildId: 's' } } } }, undefined, ['app.buildId'])()

    expect(report).not.toHaveBeenCalled()
  })

  it('should keep and report the built value when it arrives in an object environment variable', () => {
    vi.stubEnv('NUXT_APP', '{"buildId":"other","buildAssetsDir":"/assets/","cdnURL":"https://cdn.example.com/"}')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)
    const config = { app: { buildId: 'build-id', buildAssetsDir: '/_nuxt/', cdnURL: '' } }

    const useRuntimeConfig = createRuntimeConfig(config, { p: { app: { p: { buildId: 's', buildAssetsDir: 's', cdnURL: 's' } } } }, undefined, ['app.buildId', 'app.buildAssetsDir'])

    expect(useRuntimeConfig().app).toEqual({ buildId: 'build-id', buildAssetsDir: '/_nuxt/', cdnURL: 'https://cdn.example.com/' })
    expect(report).toHaveBeenCalledWith({ path: 'app.buildId', env: 'NUXT_APP', value: 'other', buildValue: 'build-id' })
    expect(report).toHaveBeenCalledWith({ path: 'app.buildAssetsDir', env: 'NUXT_APP', value: '/assets/', buildValue: '/_nuxt/' })
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('should not report an object member that holds the built value', () => {
    vi.stubEnv('NUXT_APP', '{"buildId":"build-id","cdnURL":"https://cdn.example.com/"}')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)

    createRuntimeConfig({ app: { buildId: 'build-id', cdnURL: '' } }, { p: { app: { p: { buildId: 's', cdnURL: 's' } } } }, undefined, ['app.buildId'])()

    expect(report).not.toHaveBeenCalled()
  })

  it('should ignore a prototype in an object environment variable', () => {
    vi.stubEnv('NUXT_APP', '{"__proto__":{"buildId":"other"},"cdnURL":"https://cdn.example.com/"}')
    const config = { app: { buildId: 'build-id', cdnURL: '' } }

    const useRuntimeConfig = createRuntimeConfig(config, { p: { app: { p: { buildId: 's', cdnURL: 's' } } } }, undefined, ['app.buildId'])

    expect(useRuntimeConfig().app).toEqual({ buildId: 'build-id', cdnURL: 'https://cdn.example.com/' })
  })

  it('should report a build-time value that the runtime config does not hold', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8022').mockImplementation(() => ({}) as any)
    const config = { app: { buildId: 'build-id', buildAssetsDir: '/assets/' } }

    const useRuntimeConfig = createRuntimeConfig(config, { p: { app: { p: { buildId: 's', buildAssetsDir: 's' } } } }, undefined, undefined, { 'app.buildId': 'build-id', 'app.buildAssetsDir': '/_nuxt/' })

    useRuntimeConfig()

    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({ path: 'app.buildAssetsDir', value: '/assets/', buildValue: '/_nuxt/' })
  })

  it('should not report a runtime config that holds the build-time values', () => {
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8022').mockImplementation(() => ({}) as any)

    createRuntimeConfig({ app: { buildId: 'build-id' } }, { p: { app: { p: { buildId: 's' } } } }, undefined, undefined, { 'app.buildId': 'build-id' })()

    expect(report).not.toHaveBeenCalled()
  })

  it('should report an ignored value against the built value rather than the runtime config', () => {
    vi.stubEnv('NUXT_APP_BUILD_ASSETS_DIR', '/assets/')
    const reportEnv = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)
    const reportMismatch = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8022').mockImplementation(() => ({}) as any)

    createRuntimeConfig({ app: { buildAssetsDir: '/assets/' } }, { p: { app: { p: { buildAssetsDir: 's' } } } }, undefined, ['app.buildAssetsDir'], { 'app.buildAssetsDir': '/_nuxt/' })()

    expect(reportEnv).toHaveBeenCalledWith({ path: 'app.buildAssetsDir', env: 'NUXT_APP_BUILD_ASSETS_DIR', value: '/assets/', buildValue: '/_nuxt/' })
    expect(reportMismatch).toHaveBeenCalledWith({ path: 'app.buildAssetsDir', value: '/assets/', buildValue: '/_nuxt/' })
  })

  it('should compare a build id exactly rather than as a path', () => {
    vi.stubEnv('NUXT_APP_BUILD_ID', '/release')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)

    createRuntimeConfig({ app: { buildId: './release' } }, { p: { app: { p: { buildId: 's' } } } }, undefined, ['app.buildId'], { 'app.buildId': './release' })()

    expect(report).toHaveBeenCalledWith({ path: 'app.buildId', env: 'NUXT_APP_BUILD_ID', value: '/release', buildValue: './release' })
  })

  it('should expand a default whose override is skipped', () => {
    vi.stubEnv('NITRO_ENV_EXPANSION', 'true')
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other')
    vi.stubEnv('TOKEN', 'build-id')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)
    const config = { app: { buildId: '{{TOKEN}}' } }

    const useRuntimeConfig = createRuntimeConfig(config, { p: { app: { p: { buildId: 's' } } } }, undefined, ['app.buildId'])

    expect(useRuntimeConfig().app.buildId).toBe('build-id')
    expect(report).toHaveBeenCalledWith({ path: 'app.buildId', env: 'NUXT_APP_BUILD_ID', value: 'other', buildValue: '{{TOKEN}}' })
  })

  it('should treat a relative path setting as the root it resolves to', () => {
    vi.stubEnv('NUXT_APP_BUILD_ASSETS_DIR', '/assets/')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)

    createRuntimeConfig({ app: { buildAssetsDir: '/assets/' } }, { p: { app: { p: { buildAssetsDir: 's' } } } }, undefined, ['app.buildAssetsDir'], { 'app.buildAssetsDir': './assets/' })()

    expect(report).not.toHaveBeenCalled()
  })

  it('should print a warning where the diagnostics are not bundled', () => {
    vi.stubGlobal('__TEST_DEV__', false)
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    createRuntimeConfig({ app: { buildId: 'build-id' } }, { p: { app: { p: { buildId: 's' } } } }, undefined, ['app.buildId'])()

    expect(report).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('[NUXT_E8021] `NUXT_APP_BUILD_ID` is set to `other`, but `app.buildId` is set when the app is built (`build-id`), so the variable is ignored.\n  fix: Set the value when you build the app instead.')
  })

  it('should report an ignored value once across reads', () => {
    vi.stubEnv('NUXT_APP_BUILD_ID', 'other')
    const report = vi.spyOn(runtimeConfigDiagnostics, 'NUXT_E8021').mockImplementation(() => ({}) as any)
    const useRuntimeConfig = createRuntimeConfig({ app: { buildId: 'build-id' } }, { p: { app: { p: { buildId: 's' } } } }, undefined, ['app.buildId'])

    useRuntimeConfig()
    useRuntimeConfig()
    useRuntimeConfig()

    expect(report).toHaveBeenCalledTimes(1)
  })
})

describe('toEnvKey', () => {
  it('should split words as `scule` does', () => {
    const char = fc.constantFrom('a', 'b', 'A', 'B', '1', '_', '-', '.', '/', 'é', 'É')
    fc.assert(fc.property(fc.array(char, { maxLength: 12 }).map(chars => chars.join('')), (key) => {
      expect(toEnvKey(key)).toBe(snakeCase(key).toUpperCase())
    }), { numRuns: 5000 })
    expect(toEnvKey('session_apiKey')).toBe('SESSION_API_KEY')
    expect(toEnvKey('myAPIKey')).toBe('MY_API_KEY')
  })
})
