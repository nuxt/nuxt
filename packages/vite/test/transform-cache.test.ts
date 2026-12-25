import { spawn } from 'node:child_process'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import * as sfcCompiler from 'vue/compiler-sfc'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { buildFixture, writeFiles } from './utils.ts'

const tmpDir = fileURLToPath(new URL('./.tmp/transform-cache', import.meta.url))

function createTrackingCompiler (compiled: string[]) {
  return {
    ...sfcCompiler,
    compileScript (descriptor: Parameters<typeof sfcCompiler.compileScript>[0], options: Parameters<typeof sfcCompiler.compileScript>[1]) {
      compiled.push(descriptor.filename.split('/').pop()!)
      return sfcCompiler.compileScript(descriptor, options)
    },
  }
}

async function renderBuiltRoot (dir: string): Promise<string> {
  const port = await getRandomPort('127.0.0.1')
  const server = spawn(process.execPath, [join(dir, '.output/server/index.mjs')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: 'ignore',
  })
  try {
    for (let i = 0; i < 100; i++) {
      const html = await fetch(`http://127.0.0.1:${port}/`).then(r => r.text()).catch(() => undefined)
      if (html) { return html }
      await sleep(100)
    }
    throw new Error('server did not start')
  } finally {
    server.kill()
  }
}

describe('transform cache', () => {
  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('reuses cached Vue SFC transforms on incremental edits and invalidates when an imported prop type changes', async () => {
    await rm(tmpDir, { recursive: true, force: true })
    await writeFiles(tmpDir, {
      'app/types.ts': 'export interface BadgeProps { label: string }',
      'app/components/Badge.vue': '<script setup lang="ts">\nimport type { BadgeProps } from "../types"\ndefineProps<BadgeProps>()\n</script>\n<template><span>{{ label }}</span></template>',
      'app/components/StaticCard.vue': '<script setup lang="ts">\nconst msg = ref("card")\n</script>\n<template><div>{{ msg }}</div></template>',
      'app/app.vue': '<script setup>\nimport Badge from "./components/Badge.vue"\nimport StaticCard from "./components/StaticCard.vue"\n</script>\n<template><div><Badge label="v1" /><StaticCard /></div></template>',
    })

    const coldCompiled: string[] = []
    await buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      vite: { vue: { compiler: createTrackingCompiler(coldCompiled) } },
    })
    expect(coldCompiled).toContain('Badge.vue')
    expect(coldCompiled).toContain('StaticCard.vue')

    await writeFile(join(tmpDir, 'app/app.vue'), '<script setup>\nimport Badge from "./components/Badge.vue"\nimport StaticCard from "./components/StaticCard.vue"\n</script>\n<template><div><Badge label="v2" /><StaticCard /></div></template>')
    const incrementalCompiled: string[] = []
    await buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      vite: { vue: { compiler: createTrackingCompiler(incrementalCompiled) } },
    })
    expect(incrementalCompiled).not.toContain('Badge.vue')
    expect(incrementalCompiled).not.toContain('StaticCard.vue')

    await writeFile(join(tmpDir, 'app/types.ts'), 'export interface BadgeProps { label: string; count?: number }')
    await writeFile(join(tmpDir, 'app/app.vue'), '<script setup>\nimport Badge from "./components/Badge.vue"\nimport StaticCard from "./components/StaticCard.vue"\n</script>\n<template><div><Badge label="v3" :count="42" /><StaticCard /></div></template>')
    const typeEditCompiled: string[] = []
    await buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      vite: { vue: { compiler: createTrackingCompiler(typeEditCompiled) } },
    })
    expect(typeEditCompiled).toContain('Badge.vue')
    expect(typeEditCompiled).not.toContain('StaticCard.vue')

    const html = await renderBuiltRoot(tmpDir)
    expect(html).toContain('<span>v3</span>')
    expect(html).toContain('card')
  }, 120_000)

  it('invalidates cached SFC output when vite.vue template compiler options change', async () => {
    await writeFiles(tmpDir, {
      'app/app.vue': '<template><div><!--unique-transform-cache-comment-->hello</div></template>',
    })

    async function removeOutputCaches () {
      await rm(join(tmpDir, '.output'), { recursive: true, force: true })
      await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/vue'), { recursive: true, force: true })
      await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/server'), { recursive: true, force: true })
    }

    async function buildWithComments (comments: boolean, compiled?: string[]) {
      await buildFixture(tmpDir, {
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
        nitro: { preset: 'node-server' },
        vite: {
          vue: {
            template: { compilerOptions: { comments } },
            compiler: {
              ...sfcCompiler,
              compileTemplate (options: Parameters<typeof sfcCompiler.compileTemplate>[0]) {
                compiled?.push(options.filename.split('/').pop()!)
                return sfcCompiler.compileTemplate(options)
              },
            },
          },
        },
      })
      const files = await readdir(join(tmpDir, '.output/server'), { recursive: true, withFileTypes: true })
      return (await Promise.all(files
        .filter(f => f.isFile() && f.name.endsWith('.mjs'))
        .map(f => readFile(join(f.parentPath, f.name), 'utf-8')))).join('\n')
    }

    const firstCompiled: string[] = []
    expect(await buildWithComments(false, firstCompiled)).not.toContain('unique-transform-cache-comment')
    expect(firstCompiled).toContain('app.vue')

    await removeOutputCaches()
    const cachedCompiled: string[] = []
    expect(await buildWithComments(false, cachedCompiled)).not.toContain('unique-transform-cache-comment')
    expect(cachedCompiled).not.toContain('app.vue')

    await removeOutputCaches()
    const changedCompiled: string[] = []
    expect(await buildWithComments(true, changedCompiled)).toContain('unique-transform-cache-comment')
    expect(changedCompiled).toContain('app.vue')
  }, 120_000)

  it('invalidates cached SFC output when a custom vue compiler changes', async () => {
    await writeFiles(tmpDir, {
      'app/app.vue': '<template><div>compiler-marker-before</div></template>',
    })

    const buildWithCompiler = (compiler: typeof sfcCompiler) => buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      nitro: { preset: 'node-server' },
      vite: { vue: { compiler } },
    })
    const clientCode = async () => {
      const dir = join(tmpDir, '.output/public/_nuxt')
      const names = await readdir(dir)
      return (await Promise.all(names.filter(n => n.endsWith('.js')).map(n => readFile(join(dir, n), 'utf8')))).join('\n')
    }

    await buildWithCompiler({ ...sfcCompiler })
    expect(await clientCode()).toContain('compiler-marker-before')

    await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/vue'), { recursive: true, force: true })
    await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/server'), { recursive: true, force: true })
    await rm(join(tmpDir, '.output'), { recursive: true, force: true })

    await buildWithCompiler({
      ...sfcCompiler,
      compileTemplate (options) {
        const result = sfcCompiler.compileTemplate(options)
        return { ...result, code: result.code.replaceAll('compiler-marker-before', 'compiler-marker-after') }
      },
    })
    expect(await clientCode()).toContain('compiler-marker-after')
  }, 120_000)

  it('invalidates cached SFC output when `NODE_ENV` changes', async () => {
    await writeFiles(tmpDir, {
      'app/app.vue': '<script setup lang="ts">\nconst msg = ref("hello")\n</script>\n<template><div>{{ msg }}</div></template>',
    })

    async function buildWithNodeEnv (nodeEnv: string) {
      vi.stubEnv('NODE_ENV', nodeEnv)
      const compiled: string[] = []
      try {
        await buildFixture(tmpDir, {
          experimental: { buildCache: true },
          dev: false,
          workspaceDir: tmpDir,
          vite: { vue: { compiler: createTrackingCompiler(compiled) } },
        })
      } finally {
        vi.unstubAllEnvs()
      }
      await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/vue'), { recursive: true, force: true })
      return compiled
    }

    expect(await buildWithNodeEnv('production')).toContain('app.vue')
    expect(await buildWithNodeEnv('production')).not.toContain('app.vue')
    expect(await buildWithNodeEnv('development')).toContain('app.vue')
  }, 120_000)

  it('invalidates cached import transforms when `imports.autoImport` or `imports.nativeInject` changes', async () => {
    await writeFiles(tmpDir, {
      'app/helper.ts': 'export const getValue = () => ref("auto-imported-value").value',
      'app/app.vue': '<script setup lang="ts">\nimport { getValue } from "./helper"\nconst value = getValue()\n</script>\n<template><div>{{ value }}</div></template>',
    })

    const clearOutputCaches = async () => {
      await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/vue'), { recursive: true, force: true })
      await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds/server'), { recursive: true, force: true })
      await rm(join(tmpDir, '.output'), { recursive: true, force: true })
    }

    await buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      nitro: { preset: 'node-server' },
      imports: { autoImport: false },
    })

    await clearOutputCaches()
    await buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      nitro: { preset: 'node-server' },
      imports: { autoImport: true, nativeInject: true },
    })
    expect(await renderBuiltRoot(tmpDir)).toContain('auto-imported-value')

    await clearOutputCaches()
    await buildFixture(tmpDir, {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
      nitro: { preset: 'node-server' },
      imports: { autoImport: true, nativeInject: false },
    })
    expect(await renderBuiltRoot(tmpDir)).toContain('auto-imported-value')
  }, 120_000)

  it('invalidates cached SFC transforms when a component directory switches to `island: true`', async () => {
    const secretDir = join(tmpDir, 'app/components/secret')
    await writeFiles(tmpDir, {
      'nuxt.config.ts': 'export default defineNuxtConfig({ components: [{ path: "~/components/secret", pathPrefix: false }] })',
      'app/components/secret/SecretCard.vue': '<template><div>public-v1</div></template>',
      'app/app.vue': '<script setup lang="ts">\nconst label = "parent"\n</script>\n<template><div>{{ label }}<SecretCard /></div></template>',
    })

    const clientCode = async () => {
      const dir = join(tmpDir, '.output/public/_nuxt')
      const names = await readdir(dir)
      return (await Promise.all(names.filter(n => n.endsWith('.js')).map(n => readFile(join(dir, n), 'utf8')))).join('\n')
    }

    await buildFixture(tmpDir, {
      experimental: { buildCache: true, componentIslands: true },
      dev: false,
      workspaceDir: tmpDir,
      nitro: { preset: 'node-server' },
    })
    expect(await clientCode()).toContain('public-v1')

    await writeFile(join(tmpDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({ components: [{ path: "~/components/secret", pathPrefix: false, island: true }] })')
    await writeFile(join(secretDir, 'SecretCard.vue'), '<template><div>TOP_SECRET_SERVER_DATA</div></template>')
    await rm(join(tmpDir, '.output'), { recursive: true, force: true })

    await buildFixture(tmpDir, {
      experimental: { buildCache: true, componentIslands: true },
      dev: false,
      workspaceDir: tmpDir,
      nitro: { preset: 'node-server' },
    })
    expect(await clientCode()).not.toContain('TOP_SECRET_SERVER_DATA')
  }, 120_000)
})
