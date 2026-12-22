import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'pathe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { updateAppConfig } from '@nuxt/kit'
import { configDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt, NuxtApp, NuxtConfig, NuxtJSONSchema } from 'nuxt/schema'
import { z } from 'zod'
import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { loadNuxt } from '../src/index.ts'
import { appConfigTemplate } from '../src/core/templates.ts'

const tempRoot = fileURLToPath(new URL('../../../temp/', import.meta.url))

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function createProject (files: Record<string, string>) {
  const rootDir = join(tempRoot, `app-config-schema-${randomUUID()}`)
  dirs.push(rootDir)
  for (const [path, contents] of Object.entries({ 'package.json': '{ "private": true, "type": "module" }', ...files })) {
    await mkdir(dirname(join(rootDir, path)), { recursive: true })
    await writeFile(join(rootDir, path), contents)
  }
  return rootDir
}

async function load (rootDir: string, overrides: NuxtConfig = {}) {
  const schemas: NuxtJSONSchema[] = []
  const nuxt = await loadNuxt({
    cwd: rootDir,
    ready: true,
    overrides: {
      ...overrides,
      hooks: { 'schema:resolved': (schema) => { schemas.push(structuredClone(schema)) } },
    },
  })
  return { nuxt, schemas }
}

function renderTemplate (nuxt: Nuxt, filename: string) {
  const template = nuxt.options.build.templates.find(template => template.filename === filename)!
  return template.getContents!({ nuxt, app: { configs: [] } as unknown as NuxtApp, options: {} })
}

const layerConfig = `import { z } from 'zod'
export default defineNuxtConfig({
  appConfig: {
    theme: z.object({
      primary: z.string().default('green'),
      dark: z.boolean().default(false),
    }).meta({ description: 'Theme' }),
  },
})`

describe('app config schemas', () => {
  it('uses a plain value from a higher layer as the default of a schema', async () => {
    const rootDir = await createProject({
      'layer/nuxt.config.ts': layerConfig,
      'nuxt.config.ts': `export default defineNuxtConfig({ extends: ['./layer'], appConfig: { theme: { primary: 'blue' } } })`,
    })
    const { nuxt, schemas } = await load(rootDir)
    try {
      expect(nuxt.options.appConfig.theme).toEqual({ primary: 'blue', dark: false })
      const types = await renderTemplate(nuxt, 'types/app-config-schema.d.ts')
      expect(types).toContain(`type SchemaAppConfig = {
  theme: {
    primary: string,
    dark: boolean,
  },
}`)
      expect(types).toContain(`type SchemaAppConfigInput = {
  theme?: {
    primary?: string,
    dark?: boolean,
  },
}`)
      expect(schemas).toEqual([{
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          appConfig: {
            type: 'object',
            properties: {
              theme: {
                description: 'Theme',
                type: 'object',
                properties: {
                  primary: { type: 'string', default: 'green' },
                  dark: { type: 'boolean', default: false },
                },
              },
            },
          },
        },
      }])
    } finally {
      await nuxt.close()
    }
  })

  it('inlines the defaults of schemas into the app config', async () => {
    const rootDir = await createProject({
      'layer/nuxt.config.ts': layerConfig,
      'nuxt.config.ts': `export default defineNuxtConfig({ extends: ['./layer'] })`,
    })
    const { nuxt } = await load(rootDir, {
      modules: [() => updateAppConfig({ icon: z.object({ size: z.string().default('1em') }) })],
    })
    try {
      const contents = await appConfigTemplate.getContents!({ nuxt, app: { configs: [] } as unknown as NuxtApp, options: {} })
      const inlineConfig = JSON.parse(contents.match(/const inlineConfig = (\{[\s\S]*?\n\})/)![1]!)
      expect(inlineConfig).toEqual({ nuxt: {}, theme: { primary: 'green', dark: false }, icon: { size: '1em' } })
      expect(contents).not.toContain('~standard')
    } finally {
      await nuxt.close()
    }
  })

  it('types and describes a schema from a module', async () => {
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt, schemas } = await load(rootDir, {
      modules: [() => updateAppConfig({ icon: { size: z.string().default('1em').meta({ description: 'Icon size' }) } })],
    })
    try {
      expect(nuxt.options.appConfig.icon).toEqual({ size: '1em' })
      expect(await renderTemplate(nuxt, 'types/app-config-schema.d.ts')).toContain(`type SchemaAppConfig = {
  icon: {
    size: string,
  },
}`)
      expect(schemas[0]!.properties.appConfig).toEqual({
        type: 'object',
        properties: { icon: { type: 'object', properties: { size: { type: 'string', default: '1em', description: 'Icon size' } } } },
      })
      await nuxt.callHook('build:done')
      expect(JSON.parse(await readFile(join(nuxt.options.buildDir, 'schema/nuxt.schema.json'), 'utf8'))).toEqual(schemas[0])
    } finally {
      await nuxt.close()
    }
  })

  it('merges schemas from `nuxt.config` over schemas from modules', async () => {
    const Link: z.ZodType<{ to: string, children?: unknown[] }> = z.lazy(() => z.object({ to: z.string(), children: z.array(Link).optional() }))
    const Item: z.ZodType<{ label: string, items?: unknown[] }> = z.lazy(() => z.object({ label: z.string(), items: z.array(Item).optional() }))
    const invalid = vi.spyOn(configDiagnostics, 'NUXT_B5048')
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt, schemas } = await load(rootDir, {
      appConfig: {
        nav: { mode: z.string().default('c'), extra: z.boolean().default(true) },
        sidebar: z.object({ items: z.array(Item).default([]) }),
      } as NuxtConfig['appConfig'],
      modules: [() => updateAppConfig({
        nav: z.strictObject({ title: z.string().default('Docs'), mode: z.enum(['a', 'b']).default('a') }),
        footer: z.object({ links: z.array(Link).default([]) }),
      })],
    })
    try {
      const properties = schemas[0]!.properties.appConfig.properties as Record<string, any>
      expect(nuxt.options.appConfig.nav).toEqual({ title: 'Docs', mode: 'c', extra: true })
      expect(invalid).not.toHaveBeenCalled()
      expect(properties.nav).toEqual({
        type: 'object',
        properties: {
          title: { type: 'string', default: 'Docs' },
          mode: { type: 'string', default: 'c' },
          extra: { type: 'boolean', default: true },
        },
      })
      expect(properties.footer.properties.links.items).toEqual({ $ref: '#/$defs/__schema0' })
      expect(properties.sidebar.properties.items.items).toEqual({ $ref: '#/$defs/__schema0_1' })
      expect(schemas[0]!.$defs).toEqual({
        __schema0: expect.objectContaining({ properties: expect.objectContaining({ to: { type: 'string' } }) }),
        __schema0_1: expect.objectContaining({ properties: expect.objectContaining({ label: { type: 'string' }, items: { type: 'array', items: { $ref: '#/$defs/__schema0_1' } } }) }),
      })
    } finally {
      invalid.mockRestore()
      await nuxt.close()
    }
  })

  it('drops the requiredness of a property from the schema of its object when a schema for the property overrides it', async () => {
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt, schemas } = await load(rootDir, {
      appConfig: { theme: { mode: z.string().optional(), size: z.string() } } as NuxtConfig['appConfig'],
      modules: [() => updateAppConfig({ theme: z.object({ mode: z.string(), size: z.string(), dark: z.boolean() }) })],
    })
    try {
      expect((schemas[0]!.properties.appConfig.properties as Record<string, any>).theme.required).toEqual(['size', 'dark'])
    } finally {
      await nuxt.close()
    }
  })

  it('describes a value without a default as required', async () => {
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt, schemas } = await load(rootDir, {
      appConfig: { title: z.string(), subtitle: z.string().default('Docs'), site: { name: z.string() } } as NuxtConfig['appConfig'],
    })
    try {
      const appConfig = schemas[0]!.properties.appConfig as Record<string, any>
      expect(appConfig.required).toEqual(['title'])
      expect(appConfig.properties.site.required).toEqual(['name'])
    } finally {
      await nuxt.close()
    }
  })

  it('keeps the requiredness of the higher-priority schema when merging the schemas of an object', async () => {
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt, schemas } = await load(rootDir, {
      appConfig: { theme: { palette: z.object({ mode: z.string().optional(), accent: z.string() }), font: z.object({ family: z.string().optional() }) } } as NuxtConfig['appConfig'],
      modules: [() => updateAppConfig({ theme: z.object({ palette: z.object({ mode: z.string(), keep: z.string() }), font: z.object({ family: z.string() }) }) })],
    })
    try {
      const theme = (schemas[0]!.properties.appConfig.properties as Record<string, any>).theme.properties
      expect(theme.palette.required).toEqual(['accent', 'keep'])
      expect(theme.font.required).toBeUndefined()
    } finally {
      await nuxt.close()
    }
  })

  it('renames conflicting definitions with escaped names', async () => {
    const Link = z.object({ to: z.string() }).meta({ id: 'nav/item' })
    const Item = z.object({ label: z.string() }).meta({ id: 'nav/item' })
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt, schemas } = await load(rootDir, {
      appConfig: { sidebar: z.object({ items: z.array(Item).default([]) }) } as NuxtConfig['appConfig'],
      modules: [() => updateAppConfig({ footer: z.object({ links: z.array(Link).default([]) }) })],
    })
    try {
      const properties = schemas[0]!.properties.appConfig.properties as Record<string, any>
      expect(properties.footer.properties.links.items).toEqual({ $ref: '#/$defs/nav~1item' })
      expect(properties.sidebar.properties.items.items).toEqual({ $ref: '#/$defs/nav~1item_1' })
      expect(schemas[0]!.$defs).toEqual({
        'nav/item': expect.objectContaining({ properties: { to: { type: 'string' } } }),
        'nav/item_1': expect.objectContaining({ properties: { label: { type: 'string' } } }),
      })
    } finally {
      await nuxt.close()
    }
  })

  it('types a value without a default as required, but optional in `app.config`', async () => {
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    const { nuxt } = await load(rootDir, {
      appConfig: { site: z.object({ name: z.string(), links: z.array(z.object({ to: z.string() })).default([]) }) } as NuxtConfig['appConfig'],
    })
    try {
      const types = await renderTemplate(nuxt, 'types/app-config-schema.d.ts')
      expect(types).toContain(`type SchemaAppConfig = {
  site: {
    name: string,
    links: Array<{
      to: string,
    }>,
  },
}`)
      expect(types).toContain(`type SchemaAppConfigInput = {
  site?: {
    name?: string,
    links?: Array<{
      to?: string,
    }>,
  },
}`)
    } finally {
      await nuxt.close()
    }
  })

  it('throws when a module assigns a schema to the app config directly', async () => {
    const rootDir = await createProject({ 'nuxt.config.ts': 'export default defineNuxtConfig({})' })
    await withDiagnosticsAsync(() => expect(load(rootDir, {
      modules: [(_options, nuxt) => { nuxt.options.appConfig.icon = z.string() }],
    })).rejects.toMatchObject({ code: 'NUXT_B5046' }), 'NUXT_B5046')
  })
})

describe('nuxt.schema files', () => {
  it('skips `nuxt.schema` files in the project and its layers with a warning', async () => {
    const warn = vi.spyOn(configDiagnostics, 'NUXT_B5045').mockImplementation(() => undefined as any)
    const rootDir = await createProject({
      'layer/nuxt.config.ts': 'export default defineNuxtConfig({})',
      'layer/nuxt.schema.ts': `throw new Error('loaded')\nexport default defineNuxtSchema({ appConfig: { plain: { $default: 'value' } } })`,
      'nuxt.schema.ts': `import { z } from 'zod'\nthrow new Error('loaded')\nexport default { appConfig: z.object({ title: z.string() }) }`,
      'nuxt.config.ts': `export default defineNuxtConfig({ extends: ['./layer'] })`,
    })
    try {
      const { nuxt, schemas } = await load(rootDir)
      await nuxt.close()
      expect(warn.mock.calls).toEqual([[{ filePath: '~/nuxt.schema.ts' }], [{ filePath: '~/layer/nuxt.schema.ts' }]])
      expect(schemas[0]!.properties.appConfig).toEqual({ type: 'object', properties: {} })
    } finally {
      warn.mockRestore()
    }
  })
})
