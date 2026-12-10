import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { afterEach, describe, expect, it } from 'vitest'
import type { Nuxt, NuxtApp, NuxtConfig } from 'nuxt/schema'
import type { AppConfigSchemaEntry } from '@nuxt/schema/internal'
import type { Schema } from 'untyped'
import { writeTypes } from '@nuxt/kit'
import { loadNuxt } from '../src/index.ts'
import { createAppConfigJSONSchema } from '../src/core/schema.ts'

const tempRoot = fileURLToPath(new URL('../../../temp/', import.meta.url))

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function load (entries: AppConfigSchemaEntry[], overrides: NuxtConfig = {}) {
  const rootDir = join(tempRoot, `app-config-json-schema-${randomUUID()}`)
  dirs.push(rootDir)
  await mkdir(rootDir, { recursive: true })
  await writeFile(join(rootDir, 'package.json'), '{ "private": true, "type": "module" }')
  const schemas: Schema[] = []
  const nuxt = await loadNuxt({
    cwd: rootDir,
    ready: true,
    overrides: {
      _prepare: true,
      ...overrides,
      modules: [(_options, nuxt) => { nuxt.options._appConfigSchemas = entries }],
      hooks: { 'schema:resolved': (schema) => { schemas.push(structuredClone(schema)) } },
    },
  })
  return { nuxt, schemas }
}

function renderTemplate (nuxt: Nuxt, filename: string) {
  const template = nuxt.options.build.templates.find(template => template.filename === filename)!
  return template.getContents!({ nuxt, app: { configs: [] } as unknown as NuxtApp, options: {} })
}

const themeEntry: AppConfigSchemaEntry = {
  path: ['theme'],
  node: { p: { primary: 's', dark: 'b' } },
  required: false,
  json: { type: 'object', properties: { primary: { type: 'string', default: 'green' }, dark: { type: 'boolean', default: false } } },
}

describe('app config JSON Schema', () => {
  it('merges the JSON Schema of each declared value into the resolved schema', async () => {
    const { nuxt, schemas } = await load([themeEntry], {
      appConfig: { theme: { primary: 'green', dark: false } },
      $schema: { appConfig: { theme: { legacy: { $default: 'value' } }, plain: { $default: 'value' } } },
    })
    try {
      const appConfig = schemas[0]!.properties!.appConfig!
      expect(appConfig.properties!.theme).toEqual(themeEntry.json)
      expect(appConfig.properties!.plain).toMatchObject({ type: 'string', default: 'value' })
      await writeTypes(nuxt)
      expect(JSON.parse(await readFile(join(nuxt.options.buildDir, 'schema/nuxt.schema.json'), 'utf8'))).toEqual(schemas[0])
    } finally {
      await nuxt.close()
    }
  })

  it('lists the declared values without a default as required', async () => {
    const { nuxt, schemas } = await load([
      { path: ['title'], node: 's', required: true, json: { type: 'string' } },
      { path: ['subtitle'], node: 's', required: false, json: { type: 'string', default: 'Docs' } },
    ])
    try {
      expect(schemas[0]).toMatchObject({
        type: 'object',
        properties: { appConfig: { type: 'object', required: ['title'], properties: { title: { type: 'string' }, subtitle: { type: 'string', default: 'Docs' } } } },
      })
    } finally {
      await nuxt.close()
    }
  })

  it('moves the definitions of declared values to the root of the resolved schema', async () => {
    const { nuxt, schemas } = await load([{
      path: ['footer'],
      node: { p: { links: { a: { p: { to: 's' } } } } },
      required: false,
      json: { type: 'object', properties: { links: { type: 'array', items: { $ref: '#/$defs/link' } } }, $defs: { link: { type: 'object', properties: { to: { type: 'string' } } } } },
    }])
    try {
      expect(schemas[0]!.properties!.appConfig!.properties!.footer).toEqual({ type: 'object', properties: { links: { type: 'array', items: { $ref: '#/$defs/link' } } } })
      expect((schemas[0] as Record<string, unknown>).$defs).toEqual({ link: { type: 'object', properties: { to: { type: 'string' } } } })
    } finally {
      await nuxt.close()
    }
  })

  it('leaves the declared values out of the types generated from the resolved schema', async () => {
    const { nuxt } = await load([themeEntry], {
      appConfig: { theme: { primary: 'green', dark: false } },
      $schema: { appConfig: { theme: { legacy: { $default: 'value' } }, plain: { $default: 'value' } } },
    })
    try {
      await writeTypes(nuxt)
      const types = await readFile(join(nuxt.options.buildDir, 'schema/nuxt.schema.d.ts'), 'utf8')
      expect(types).toContain('plain?: string')
      expect(types).not.toContain('theme')
      expect(await renderTemplate(nuxt, 'types/app-config-schema.d.ts')).toContain(`type SchemaAppConfig = {
  theme: {
    primary: string,
    dark: boolean,
  },
}`)
    } finally {
      await nuxt.close()
    }
  })

  it('reuses identical definitions and points local references at the location of each value', () => {
    const link = { type: 'object', properties: { to: { type: 'string' } } }
    const schema = createAppConfigJSONSchema([
      { path: ['footer'], node: '*', required: false, json: { $ref: '#/$defs/link', $defs: { link } } },
      { path: ['header'], node: '*', required: false, json: { $ref: '#/$defs/link', $defs: { link } } },
      { path: ['tree'], node: '*', required: false, json: { type: 'object', properties: { next: { $ref: '#' }, label: { $ref: '#/properties/next' } } } },
    ])
    expect(schema.$defs).toEqual({ link })
    expect(schema.properties.appConfig.properties).toEqual({
      footer: { $ref: '#/$defs/link' },
      header: { $ref: '#/$defs/link' },
      tree: { type: 'object', properties: { next: { $ref: '#/properties/appConfig/properties/tree' }, label: { $ref: '#/properties/appConfig/properties/tree/properties/next' } } },
    })
  })

  it('leaves the resolved schema as it is without declared values', async () => {
    const { nuxt, schemas } = await load([], { $schema: { appConfig: { plain: { $default: 'value' } } } })
    try {
      expect(schemas[0]).not.toHaveProperty('$defs')
      expect(schemas[0]!.properties!.appConfig!.properties).toEqual({ plain: expect.objectContaining({ default: 'value' }) })
    } finally {
      await nuxt.close()
    }
  })
})
