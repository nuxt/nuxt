import { readFile, rm, symlink } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveModulePath } from 'exsolve'
import { join } from 'pathe'
import { exec } from 'tinyexec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { describeMissingPackage, getMissingPackage, shouldReportJitiFallbackOnce } from '../src/internal/jiti.ts'
import { createTempDir, writeFiles } from './utils.ts'
import nuxt from '../../nuxt/package.json' with { type: 'json' }

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const kitEntry = pathToFileURL(join(repoRoot, 'packages/kit/src/index.ts')).href
const jitiInternal = pathToFileURL(join(repoRoot, 'packages/kit/src/internal/jiti.ts')).href

/** Makes `jiti` unreachable entirely, shared with the `no-jiti` test project. */
const BLOCK_ALL = pathToFileURL(join(repoRoot, 'test/no-jiti/block-jiti-loader.mjs')).href

/**
 * Makes the bare specifier `jiti` unresolvable while still allowing it to be loaded by absolute
 * path, standing in for a layout where `jiti` is present in the project but not linked as a peer
 * dependency of `@nuxt/kit`.
 */
const BLOCK_BARE = `let lookups = 0
export function resolve (specifier, context, next) {
  if (specifier === 'jiti') {
    if (++lookups > 1) { console.error('jiti was looked for more than once') }
    throw new Error('jiti is unavailable')
  }
  return next(specifier, context)
}`

// The runners execute in a plain node process: under the test runner's module loader the imports
// are resolved by vite and never reach the runtime paths being tested.
const CLASSIFY = `const [entry, target] = process.argv.slice(-2)
const { isLoaderError, getMissingCjsGlobal } = await import(entry)
try {
  await import(target)
  console.log(JSON.stringify({ imported: true }))
} catch (error) {
  console.log(JSON.stringify({ code: error.code, isLoaderError: isLoaderError(error), missingCjsGlobal: getMissingCjsGlobal(error) ?? null }))
}`

const LOAD = `const { hook, cwd, config, module: id, alias = {}, loads = 1, nodeVersion } = JSON.parse(process.argv.at(-1))
if (hook) { (await import('node:module')).register(hook) }
if (nodeVersion) { Object.defineProperty(process.versions, 'node', { value: nodeVersion }) }
const kit = await import(${JSON.stringify(kitEntry)})
const result = { ok: true }
try {
  if (config) {
    result.value = (await kit.loadNuxtConfig({ cwd })).runtimeConfig?.value ?? null
  }
  if (id) {
    const nuxt = { options: { rootDir: cwd, alias, modulesDir: [cwd + '/node_modules'] } }
    for (let i = 0; i < loads; i++) {
      result.module = typeof (await kit.loadNuxtModuleInstance(id, nuxt)).nuxtModule
    }
  }
  console.log(JSON.stringify(result))
} catch (error) {
  console.log(JSON.stringify({ ok: false, code: error.code, message: error.message, fix: error.fix }))
}`

interface LoadOptions {
  cwd: string
  hook?: string
  config?: boolean
  module?: string
  alias?: Record<string, string>
  loads?: number
  nodeVersion?: string
  execArgv?: string[]
  env?: Record<string, string>
}

interface LoadResult { ok: boolean, value?: unknown, module?: string, code?: string, message?: string, fix?: string, logs: string }

async function runNode (script: string, args: string[], cwd: string, { execArgv = [], env }: { execArgv?: string[], env?: Record<string, string> } = {}) {
  const { stdout, stderr } = await exec(process.execPath, [...execArgv, '--input-type=module', '-e', script, '--', ...args], { nodeOptions: { cwd, env: env && { ...process.env, ...env } } })
  const line = stdout.trim().split('\n').at(-1)
  if (!line) {
    throw new Error(`no output: ${stderr}`)
  }
  return { ...JSON.parse(line), logs: stdout + stderr }
}

function load ({ execArgv, env, ...options }: LoadOptions): Promise<LoadResult> {
  return runNode(LOAD, [JSON.stringify(options)], options.cwd, { execArgv, env })
}

const USES_DIRNAME = `export default { runtimeConfig: { value: __dirname ? 'ok' : 'no' } }\n`

// Throws a different message on each evaluation, so a retry is distinguishable from a single run
const COUNTED_THROW = `import { appendFileSync, readFileSync } from 'node:fs'
const log = new URL('./runs.log', import.meta.url)
appendFileSync(log, '.')
throw new Error(\`run \${readFileSync(log, 'utf-8').length}\`)
`

describe('jiti fallback', { concurrent: false, timeout: 60_000 }, () => {
  let dir: string
  let blockBare: string

  beforeAll(async () => {
    dir = await createTempDir('kit-loader-error-')
    blockBare = pathToFileURL(join(dir, 'block-bare.mjs')).href
    await writeFiles(dir, {
      'package.json': { name: 'loader-error-fixture', private: true, type: 'module' },
      'block-bare.mjs': BLOCK_BARE,
      'nested.ts': 'export const nested = 1\n',
      'extensionless-import.ts': 'import { nested } from \'./nested\'\nexport default () => nested\n',
      'json-import.ts': 'import pkg from \'./package.json\'\nexport default () => pkg\n',
      'throws.ts': 'throw new Error(\'boom\')\n',
      'dirname.ts': 'const here = __dirname\nexport default () => here\n',
      'requires.ts': 'const pkg = require(\'./package.json\')\nexport default () => pkg\n',
      'unrelated-reference.ts': 'export default () => 1\nmy__dirname\n',
      'alias-import.ts': 'import { nested } from \'#shared/nested.ts\'\nexport default () => nested\n',
      'missing-package.ts': 'import { value } from \'@undeclared/package\'\nexport default () => value\n',
      'node_modules/ts-module/package.json': { name: 'ts-module', type: 'module' },
      'node_modules/ts-module/index.ts': 'const value: number = 1\nexport default () => value\n',
    })
  })

  afterAll(() => rm(dir, { force: true, recursive: true }))

  const loadModule = (file: string, options: Omit<LoadOptions, 'cwd' | 'module'> = {}) => load({ cwd: dir, module: join(dir, file), ...options })

  async function loadConfig (name: string, source: string, { pkg = {}, nuxtDependencies, hook, env }: { pkg?: Record<string, unknown>, nuxtDependencies?: Record<string, string>, hook?: string, env?: Record<string, string> } = {}) {
    const cwd = join(dir, 'configs', name)
    await writeFiles(cwd, {
      'package.json': { name: `config-${name}`, private: true, type: 'module', ...pkg },
      'nuxt.config.ts': source,
      ...nuxtDependencies && { 'node_modules/nuxt/package.json': { name: 'nuxt', version: '4.0.0', dependencies: nuxtDependencies } },
    })
    return { cwd, ...await load({ cwd, config: true, hook, env }) }
  }

  it.each([
    ['extensionless-import.ts', { code: 'ERR_MODULE_NOT_FOUND', isLoaderError: true, missingCjsGlobal: null }],
    ['json-import.ts', { code: 'ERR_IMPORT_ATTRIBUTE_MISSING', isLoaderError: true, missingCjsGlobal: null }],
    ['alias-import.ts', { code: 'ERR_PACKAGE_IMPORT_NOT_DEFINED', isLoaderError: true, missingCjsGlobal: null }],
    ['throws.ts', { isLoaderError: false, missingCjsGlobal: null }],
    ['dirname.ts', { isLoaderError: false, missingCjsGlobal: '__dirname' }],
    ['requires.ts', { isLoaderError: false, missingCjsGlobal: 'require' }],
    ['unrelated-reference.ts', { isLoaderError: false, missingCjsGlobal: null }],
  ])('should classify the native import failure of %s', async (file, expected) => {
    const target = pathToFileURL(join(dir, file)).href
    const result = await runNode(CLASSIFY, [jitiInternal, target], dir)
    expect({ ...result, logs: undefined }).toStrictEqual({ ...expected, logs: undefined })
  })

  it.each([
    ['extensionless-import.ts', 'import `nested.ts` rather than `nested`'],
    ['json-import.ts', 'with { type: \'json\' }'],
    ['alias-import.ts', 'Use a relative import'],
  ])('should load %s through jiti and tell the user how to load it natively', async (file, hint) => {
    const result = await loadModule(file, { alias: { '#shared/': dir + '/' } })
    expect(result).toMatchObject({ ok: true, module: 'function' })
    expect(result.logs).toContain('NUXT_B8023')
    expect(result.logs).toContain(hint)
    expect(result.logs).toMatch(/(?:add|install|i) -D "jiti@/)
  })

  it('should load a module using `__dirname` through jiti, warning once per process', async () => {
    const result = await loadModule('dirname.ts', { loads: 3 })
    expect(result).toMatchObject({ ok: true, module: 'function' })
    expect(result.logs.match(/NUXT_B8023/g)).toHaveLength(1)
    expect(result.logs).toContain('__dirname is not defined')
  })

  it('should load a module using `require` through jiti', async () => {
    await expect(loadModule('requires.ts')).resolves.toMatchObject({ ok: true, module: 'function' })
  })

  it('should only point at the module author for an installed module', async () => {
    expect((await loadModule('node_modules/ts-module/index.ts')).logs).toContain('Report it to the module author')
    expect((await loadModule('extensionless-import.ts')).logs).not.toContain('module author')
  })

  it('should not warn when a module loads natively', async () => {
    expect((await loadModule('nested.ts')).logs).not.toContain('NUXT_B8023')
  })

  it('should not retry a module that threw an unrelated ReferenceError', async () => {
    const result = await loadModule('unrelated-reference.ts')
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/my__dirname is not defined/)
    expect(result.logs).not.toContain('NUXT_B8023')
  })

  it('should report the module\'s own error rather than retrying it', async () => {
    const result = await loadModule('throws.ts')
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B8018' })
    expect(result.message).toMatch(/boom/)
  })

  it.each([
    ['without jiti', true],
    ['with jiti', false],
  ])('should name a package that is not installed rather than offering jiti for a module (%s)', async (_, blockJiti) => {
    const result = await loadModule('missing-package.ts', blockJiti ? { hook: blockBare } : {})
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B8020' })
    expect(result.fix).toMatch(/^`@undeclared\/package` is not installed as a dependency of your project\. Run `.* -D @undeclared\/package` to add it\.$/)
    expect(result.logs).not.toContain('jiti')
  })

  it('should name a package that is not installed rather than offering jiti for a config file', async () => {
    const result = await loadConfig('missing-package', 'import { value } from \'@undeclared/package\'\nexport default { runtimeConfig: { value } }\n', { hook: blockBare })
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B5017' })
    expect(result.fix).toMatch(/^`@undeclared\/package` is not installed as a dependency of your project\. Run `.* -D @undeclared\/package` to add it\.$/)
    expect(result.logs).not.toContain('jiti')
  })

  it('should warn about a package that only jiti can find, even in a project that depends on jiti', async () => {
    await writeFiles(join(dir, 'node-path'), {
      'node_modules/@phantom/package/package.json': { name: '@phantom/package', version: '1.0.0', main: 'index.js' },
      'node_modules/@phantom/package/index.js': 'exports.value = \'phantom\'\n',
    })
    // `require.resolve`, which jiti falls back to, reads `NODE_PATH`. `import()` does not, unless a
    // hook preloaded through `NODE_OPTIONS` adds it (as pnpm does under its global virtual store).
    await writeFiles(join(dir, 'configs/phantom-package/layer'), {
      'nuxt.config.ts': 'import { value } from \'@phantom/package\'\nexport default { runtimeConfig: { layer: value } }\n',
    })
    const result = await loadConfig('phantom-package', 'import { value } from \'@phantom/package\'\nexport default { extends: [\'./layer\'], runtimeConfig: { value } }\n', {
      pkg: { devDependencies: { jiti: '^2.7.0' } },
      env: { NODE_PATH: join(dir, 'node-path/node_modules'), NODE_OPTIONS: '' },
    })
    expect(result).toMatchObject({ ok: true, value: 'phantom' })
    expect(result.logs.match(/NUXT_B5023/g)).toHaveLength(2)
    expect(result.logs).toMatch(/fix: `@phantom\/package` is not installed as a dependency of your project\. Run `.* -D @phantom\/package` to add it\.\n/)
    expect(result.logs).not.toMatch(/keep loading it through jiti/)
  })

  it('should point at the author of a module importing a package that only jiti can find', async () => {
    await writeFiles(join(dir, 'node-path'), {
      'node_modules/@phantom/module-dependency/package.json': { name: '@phantom/module-dependency', version: '1.0.0', main: 'index.js' },
      'node_modules/@phantom/module-dependency/index.js': 'exports.value = () => {}\n',
    })
    await writeFiles(dir, {
      'node_modules/phantom-module/package.json': { name: 'phantom-module', type: 'module' },
      'node_modules/phantom-module/index.mjs': 'import { value } from \'@phantom/module-dependency\'\nexport default value\n',
    })
    const result = await loadModule('node_modules/phantom-module/index.mjs', { env: { NODE_PATH: join(dir, 'node-path/node_modules'), NODE_OPTIONS: '' } })
    expect(result).toMatchObject({ ok: true, module: 'function' })
    expect(result.logs).toContain('NUXT_B8023')
    expect(result.logs).toMatch(/fix: `@phantom\/module-dependency` is not a dependency of `phantom-module`, which imports it\. Report it to the author of `phantom-module`, and until then run `.* -D @phantom\/module-dependency` to add it to your project\.\n/)
    expect(result.logs).not.toMatch(/keep loading it through jiti/)
  })

  it('should name a package that jiti cannot find either', async () => {
    const result = await loadConfig('missing-package-with-jiti', 'import { value } from \'@undeclared/package\'\nexport default { runtimeConfig: { value } }\n')
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B5017' })
    expect(result.fix).toContain('`@undeclared/package` is not installed as a dependency of your project.')
    expect(result.fix).not.toContain('jiti')
  })

  it('should explain a missing CJS global when jiti cannot be loaded', async () => {
    const result = await loadModule('dirname.ts', { hook: blockBare })
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B8020' })
    expect(result.fix).toMatch(/does not provide the CommonJS globals/)
    expect(result.fix).toMatch(/import\.meta\.dirname/)
    expect(result.fix).toMatch(/jiti/)
  })

  it('should retry any config file failure through jiti and warn', async () => {
    const result = await loadConfig('cjs-globals', USES_DIRNAME)
    expect(result).toMatchObject({ ok: true, value: 'ok' })
    expect(result.logs).toContain('NUXT_B5023')
  })

  it('should retry a config file using `require`', async () => {
    const result = await loadConfig('own-error', 'const { format } = require(\'node:util\')\nexport default { runtimeConfig: { value: format(\'%s-%s\', \'a\', \'b\') } }\n')
    expect(result).toMatchObject({ ok: true, value: 'a-b' })
  })

  it('should retry a config file that threw for its own reasons, but report its first error', async () => {
    const result = await loadConfig('always-throws', COUNTED_THROW)
    expect(result).toMatchObject({ ok: false, message: 'run 1' })
    expect(result.code).toBeUndefined()
    expect(result.logs).not.toContain('NUXT_B5023')
    await expect(readFile(join(result.cwd, 'runs.log'), 'utf-8')).resolves.toBe('..')
  })

  it('should not reach for jiti at all when a config file threw for its own reasons', async () => {
    const result = await loadConfig('own-bug-no-jiti', COUNTED_THROW, { hook: blockBare })
    expect(result).toMatchObject({ ok: false, message: 'run 1' })
    expect(result.code).toBeUndefined()
    expect(result.logs).not.toContain('jiti')
    await expect(readFile(join(result.cwd, 'runs.log'), 'utf-8')).resolves.toBe('.')
  })

  it('should surface a distinct jiti failure rather than the missing global', async () => {
    const result = await loadConfig('distinct-under-jiti', 'const here = __dirname\nthrow new Error(`threw under jiti from ${typeof here}`)\n')
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/threw under jiti from string/)
    expect(result.message).not.toMatch(/__dirname/)
  })

  it('should not report a fallback for a Nuxt 4 project, whose nuxt depends on jiti', async () => {
    const cwd = join(dir, 'configs/nuxt-4')
    await writeFiles(cwd, { 'node_modules/nuxt/package.json': { name: 'nuxt', version: '4.0.0', dependencies: { jiti: '^2.7.0' } } })
    expect(shouldReportJitiFallbackOnce(join(cwd, 'nuxt.config.ts'), cwd, 4)).toBe(false)
    expect(shouldReportJitiFallbackOnce(join(cwd, 'nuxt.config.ts'), cwd, 5)).toBe(true)
  })

  it('should warn a project whose nuxt depends on jiti when loading its config', async () => {
    const result = await loadConfig('nuxt-4-config', `export default { future: { compatibilityVersion: 4 }, runtimeConfig: { value: __dirname ? 'ok' : 'no' } }\n`, { nuxtDependencies: { jiti: '^2.7.0' } })
    expect(result).toMatchObject({ ok: true, value: 'ok' })
    expect(result.logs).toContain('NUXT_B5023')
  })

  it('should warn a Nuxt 5 project that has not asked for jiti', async () => {
    const result = await loadConfig('nuxt-5', USES_DIRNAME, { nuxtDependencies: {} })
    expect(result).toMatchObject({ ok: true, value: 'ok' })
    expect(result.logs).toContain('NUXT_B5023')
    expect(result.logs).toContain('import.meta.dirname')
  })

  it('should not warn a Nuxt 5 project that installed jiti itself', async () => {
    const result = await loadConfig('nuxt-5-with-jiti', USES_DIRNAME, { pkg: { devDependencies: { jiti: '^2.7.0' } }, nuxtDependencies: {} })
    expect(result).toMatchObject({ ok: true, value: 'ok' })
    expect(result.logs).not.toContain('NUXT_B5023')
  })

  it('should tell a Nuxt 5 project without jiti how to load a config using CJS globals', async () => {
    const result = await loadConfig('nuxt-5-no-jiti', USES_DIRNAME, { nuxtDependencies: {}, hook: blockBare })
    expect(result.code).toBe('NUXT_B5021')
    expect(result.fix).toMatch(/import\.meta\.dirname/)
    expect(result.fix).toMatch(/jiti/)
  })

  it('should not warn when a config file loads natively', async () => {
    const result = await loadConfig('native', 'export default { runtimeConfig: { value: \'native\' } }\n')
    expect(result).toMatchObject({ ok: true, value: 'native' })
    expect(result.logs).not.toContain('NUXT_B5023')
  })

  it('should suggest `"type": "module"` in place of the runtime warning for a typeless package', async () => {
    const result = await loadConfig('typeless', 'export default { runtimeConfig: { value: \'typeless\' } }\n', { pkg: { type: undefined } })
    expect(result).toMatchObject({ ok: true, value: 'typeless' })
    expect(result.logs.match(/NUXT_B5040/g)).toHaveLength(1)
    expect(result.logs).toContain(`\`${join(result.cwd, 'nuxt.config.ts')}\` uses ES module syntax`)
    expect(result.logs).toContain(`\`"type": "module"\` to \`${join(result.cwd, 'package.json')}\``)
    expect(result.logs).not.toContain('MODULE_TYPELESS_PACKAGE_JSON')
  })

  it('should leave the runtime warning about a typeless module the config imports as it is', async () => {
    await writeFiles(join(dir, 'configs', 'typeless-helper'), {
      'package.json': { name: 'typeless-helper', private: true },
      'helper.ts': 'export const value = \'helper\'\n',
    })
    const result = await loadConfig('imports-typeless', 'import { value } from \'../typeless-helper/helper.ts\'\nexport default { runtimeConfig: { value } }\n')
    expect(result).toMatchObject({ ok: true, value: 'helper' })
    expect(result.logs).not.toContain('NUXT_B5040')
    expect(result.logs).toContain('MODULE_TYPELESS_PACKAGE_JSON')
  })
})

describe('getMissingPackage', () => {
  const notFound = (specifier: string, importer = '/project/nuxt.config.ts') => Object.assign(
    new Error(`Cannot find package '${specifier}' imported from ${importer}\nDid you mean to import "${specifier}/dist/index.mjs"?`),
    { code: 'ERR_MODULE_NOT_FOUND' },
  )

  it.each(['@rolldown/pluginutils', 'lodash'])('should find the package in %s', (name) => {
    expect(getMissingPackage(notFound(name))).toStrictEqual({ name, importer: '/project/nuxt.config.ts' })
  })

  it.each(['~', '@/foo', '#build'])('should not treat %s as a package', (specifier) => {
    expect(getMissingPackage(notFound(specifier))).toBeUndefined()
  })

  it('should not treat an alias as a package', () => {
    expect(getMissingPackage(notFound('assets'), { assets: '/project/assets' })).toBeUndefined()
    expect(getMissingPackage(notFound('assets'), { 'assets/': '/project/assets/' })).toBeUndefined()
    expect(getMissingPackage(notFound('@alias/pkg'), { '@alias': '/project/alias' })).toBeUndefined()
    expect(getMissingPackage(notFound('@alias/pkg'), { '@alias/': '/project/alias/' })).toBeUndefined()
    expect(getMissingPackage(notFound('utils'), { 'utils/helpers': '/project/helpers.ts' })).toBeUndefined()
    expect(getMissingPackage(notFound('utils'), { 'utilities/helpers': '/project/helpers.ts' })).toMatchObject({ name: 'utils' })
  })

  it('should ignore a file that could not be found', () => {
    const error = Object.assign(new Error('Cannot find module \'/project/nested\' imported from /project/nuxt.config.ts'), { code: 'ERR_MODULE_NOT_FOUND' })
    expect(getMissingPackage(error)).toBeUndefined()
  })

  it('should point at the author of an installed package that imports it', async () => {
    const missing = getMissingPackage(notFound('undeclared', '/project/node_modules/@scope/module/dist/module.mjs'))!
    const hint = await describeMissingPackage(missing, repoRoot)
    expect(hint).toMatch(/^`undeclared` is not a dependency of `@scope\/module`, which imports it\. Report it to the author of `@scope\/module`, and until then run `.* -D undeclared` to add it to your project\.$/)
  })
})

describe('without type stripping', { concurrent: false, timeout: 60_000 }, () => {
  let dir: string

  const STRIP_REPO_SOURCES = `import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
const repo = ${JSON.stringify(pathToFileURL(repoRoot).href)}
export function resolve (specifier, context, next) {
  if (specifier === 'jiti' || /[/\\\\]jiti[/\\\\]/.test(specifier)) { throw new Error('jiti is unavailable') }
  return next(specifier, context)
}
export async function load (url, context, next) {
  if (url.startsWith(repo) && !url.includes('/node_modules/') && /\\.m?ts$/.test(new URL(url).pathname)) {
    return { format: 'module', source: stripTypeScriptTypes(await readFile(new URL(url), 'utf8')), shortCircuit: true }
  }
  return next(url, context)
}`

  beforeAll(async () => {
    dir = await createTempDir('kit-no-type-stripping-')
    await writeFiles(dir, {
      'hook.mjs': STRIP_REPO_SOURCES,
      'project/package.json': { name: 'no-type-stripping-fixture', private: true, type: 'module' },
      'project/nuxt.config.ts': 'const value: string = \'typed\'\nexport default { runtimeConfig: { value } }\n',
      'yaml-import/package.json': { name: 'yaml-import-fixture', private: true, type: 'module' },
      'yaml-import/nuxt.config.mjs': 'import \'./data.yaml\'\nexport default {}\n',
      'yaml-import/data.yaml': 'value: 1\n',
    })
  })

  afterAll(() => rm(dir, { force: true, recursive: true }))

  const loadConfig = (nodeVersion: string, project = 'project') => load({
    cwd: join(dir, project),
    config: true,
    hook: pathToFileURL(join(dir, 'hook.mjs')).href,
    nodeVersion,
    execArgv: ['--no-experimental-strip-types'],
  })

  it('should suggest upgrading Node.js before installing jiti on an unsupported Node.js', async () => {
    const result = await loadConfig('22.12.0')
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B5017' })
    expect(result.message).toContain('Unknown file extension ".ts"')
    expect(result.fix).toMatch(/^Upgrade Node\.js to a supported version \(`[^`]+`\)\. Alternatively, run `.*"jiti@[^`]+` and Nuxt will load it through jiti instead\.$/)
    expect(result.fix).toContain(`(\`${nuxt.engines.node}\`)`)
  })

  it('should suggest turning type stripping back on for a supported Node.js', async () => {
    const result = await loadConfig('24.15.0')
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B5017' })
    expect(result.fix).toMatch(/^Type stripping is turned off in this Node\.js process\. .* Alternatively, run `.*"jiti@[^`]+` and Nuxt will load it through jiti instead\.$/)
  })

  it('should not suggest upgrading Node.js for a file type it cannot load either', async () => {
    const result = await loadConfig('22.12.0', 'yaml-import')
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B5017' })
    expect(result.message).toContain('Unknown file extension ".yaml"')
    expect(result.fix).not.toContain('Node.js')
  })
})

// `enum` is the cheapest syntax the runtime refuses to strip, so both the config and the module
// in the fixture can only be loaded through jiti.
describe('jiti resolution', { concurrent: false, timeout: 60_000 }, () => {
  // Created outside the repository on purpose: resolution walks up through `node_modules`, so a
  // fixture inside the workspace would find the repo's own `nuxt` and `jiti` and prove nothing.
  let tempDir: string
  let projectDir: string

  const installedJiti = join(resolveModulePath('jiti', { from: import.meta.url }), '../..')

  const run = (hook: string) => load({ cwd: projectDir, hook, config: true, module: 'enum-module' })

  beforeAll(async () => {
    tempDir = await createTempDir('nuxt-jiti-')
    projectDir = join(tempDir, 'project')
    await writeFiles(tempDir, {
      'block-bare.mjs': BLOCK_BARE,
      'project/package.json': { name: 'jiti-fixture', private: true, type: 'module' },
      'project/nuxt.config.ts': 'enum Marker { value }\nexport default { runtimeConfig: { value: Marker.value } }\n',
      'project/node_modules/enum-module/package.json': { name: 'enum-module', version: '1.0.0', type: 'module', exports: './index.ts' },
      'project/node_modules/enum-module/index.ts': 'enum Kind { a }\nexport default () => { void Kind.a }\n',
    })
  })

  afterAll(() => rm(tempDir, { recursive: true, force: true }))

  const blockBare = () => pathToFileURL(join(tempDir, 'block-bare.mjs')).href

  it('falls back to a project-level jiti when it is not resolvable from @nuxt/kit', async () => {
    const projectJiti = join(projectDir, 'node_modules/jiti')
    await symlink(installedJiti, projectJiti, 'dir')
    try {
      await expect(run(blockBare())).resolves.toMatchObject({ ok: true, value: 0, module: 'function' })
    } finally {
      await rm(projectJiti, { recursive: true, force: true })
    }
  })

  // A project depends on `nuxt`, not on what `nuxt` depends on, so under an isolated
  // `node_modules` the `jiti` that Nuxt 3 and 4 install is only reachable by hopping through the
  // `nuxt` package itself. This fixture reproduces that layout.
  it('falls back to the jiti that nuxt depends on', async () => {
    const store = join(projectDir, 'node_modules/.store/nuxt/node_modules')
    await writeFiles(store, {
      'nuxt/package.json': { name: 'nuxt', version: '4.5.1', type: 'module', main: 'index.mjs' },
      'nuxt/index.mjs': 'export default {}\n',
    })
    await symlink(installedJiti, join(store, 'jiti'), 'dir')
    await symlink(join(store, 'nuxt'), join(projectDir, 'node_modules/nuxt'), 'dir')
    try {
      await expect(run(blockBare())).resolves.toMatchObject({ ok: true, value: 0, module: 'function' })
    } finally {
      await rm(join(projectDir, 'node_modules/nuxt'), { recursive: true, force: true })
      await rm(join(projectDir, 'node_modules/.store'), { recursive: true, force: true })
    }
  })

  // Proves the two tests above exercise the fallbacks rather than passing because jiti happens to
  // be resolvable some other way.
  it('has nothing to fall back to once neither is present', async () => {
    await expect(run(blockBare())).resolves.toMatchObject({ ok: false, code: 'NUXT_B5017' })
  })

  it('reports how to install jiti when it cannot be found anywhere', async () => {
    const result = await run(BLOCK_ALL)
    expect(result).toMatchObject({ ok: false, code: 'NUXT_B5017' })
    expect(result.message).toMatch(/could not be loaded/)
    expect(result.fix).not.toContain('Node.js')
  })

  const INSTALL_DURING_LOOKUP = `const [hook, entry, target, destination] = process.argv.slice(-4)
const { register } = await import('node:module')
register(hook)
const { symlink } = await import('node:fs/promises')
const { loadJiti } = await import(entry)
const before = !!await loadJiti({ rootDir: process.cwd(), install: false })
await symlink(target, destination, 'dir')
const after = !!await loadJiti({ rootDir: process.cwd(), install: false })
console.log(JSON.stringify({ before, after }))`

  it('finds a project-level jiti installed after a failed lookup', async () => {
    const projectJiti = join(projectDir, 'node_modules/jiti')
    try {
      await expect(runNode(INSTALL_DURING_LOOKUP, [blockBare(), jitiInternal, installedJiti, projectJiti], projectDir)).resolves.toMatchObject({ before: false, after: true })
    } finally {
      await rm(projectJiti, { recursive: true, force: true })
    }
  })

  it('finds the jiti that nuxt depends on installed after a failed lookup', async () => {
    const store = join(projectDir, 'node_modules/.store/nuxt/node_modules')
    await writeFiles(store, {
      'nuxt/package.json': { name: 'nuxt', version: '4.5.1', type: 'module', main: 'index.mjs' },
      'nuxt/index.mjs': 'export default {}\n',
    })
    await symlink(join(store, 'nuxt'), join(projectDir, 'node_modules/nuxt'), 'dir')
    try {
      await expect(runNode(INSTALL_DURING_LOOKUP, [blockBare(), jitiInternal, installedJiti, join(store, 'jiti')], projectDir)).resolves.toMatchObject({ before: false, after: true })
    } finally {
      await rm(join(projectDir, 'node_modules/nuxt'), { recursive: true, force: true })
      await rm(join(projectDir, 'node_modules/.store'), { recursive: true, force: true })
    }
  })
})
