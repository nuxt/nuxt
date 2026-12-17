import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import ts from 'typescript'

const RELATIVE_IMPORT_RE = /^(?:import|export)\s[^"';]*?from\s*["'](\.\.?\/[^"']+)["']|^import\s*["'](\.\.?\/[^"']+)["']/gm
const bundler = { moduleResolution: ts.ModuleResolutionKind.Bundler }

const consumer = mkdtempSync(join(tmpdir(), 'nuxt-packed-'))
try {
  execFileSync('pnpm', ['--config.ignore-scripts=true', 'pack', '--pack-destination', consumer], {
    cwd: join(import.meta.dirname, '../packages/nuxt'),
  })
  const tarball = readdirSync(consumer).find(file => file.endsWith('.tgz'))!
  const pkg = join(consumer, 'node_modules/nuxt')
  mkdirSync(pkg, { recursive: true })
  execFileSync('tar', ['-xzf', join(consumer, tarball), '--strip-components=1', '-C', pkg])

  const entry = join(consumer, 'index.mts')
  const resolve = createRequire(entry).resolve
  const app = resolve('nuxt/app')
  for (const name of ['app', 'server', 'internal/renderer', 'internal/runtime-config', 'internal/dev-error', 'internal/dev-error/sourcemap', 'internal/entry']) {
    const specifier = `nuxt/${name}`
    const runtime = resolve(specifier)
    assert.match(runtime, /\.mjs$/)
    const { resolvedModule } = ts.resolveModuleName(specifier, entry, bundler, ts.sys)
    const declaration = runtime.replace(/\.mjs$/, '.d.mts').replaceAll('\\', '/')
    assert.equal(resolvedModule?.resolvedFileName, declaration)
    const legacy = ts.resolveModuleName(specifier, entry, { moduleResolution: ts.ModuleResolutionKind.Node10 }, ts.sys)
    assert.equal(legacy.resolvedModule?.resolvedFileName, name === 'app' ? join(pkg, 'app.d.ts').replaceAll('\\', '/') : declaration)
  }
  const appShim = ts.resolveModuleName('./dist/app/index.mjs', join(pkg, 'app.d.ts'), bundler, ts.sys)
  assert.equal(appShim.resolvedModule?.resolvedFileName, app.replace(/\.mjs$/, '.d.mts').replaceAll('\\', '/'))

  const unresolved: string[] = []
  for (const file of globSync('dist/**/*.{mjs,d.mts,d.vue.ts}', { cwd: pkg })) {
    const path = join(pkg, file)
    const source = readFileSync(path, 'utf8')
    const specifiers = file.endsWith('.mjs')
      ? [...source.matchAll(RELATIVE_IMPORT_RE)].map(match => match[1] ?? match[2]!)
      : ts.preProcessFile(source).importedFiles.map(i => i.fileName).filter(s => s.startsWith('.'))
    for (const specifier of specifiers) {
      const found = file.endsWith('.mjs')
        ? existsSync(join(dirname(path), specifier))
        : !!ts.resolveModuleName(specifier, path, bundler, ts.sys).resolvedModule
      if (!found) {
        unresolved.push(`${file}: ${specifier}`)
      }
    }
  }
  assert.deepEqual(unresolved, [])

  const fromApp = createRequire(app).resolve
  assert.equal(fromApp('#app'), app)
  for (const id of ['#app/nuxt', '#unhead/composables', '#pages/composables']) {
    assert.match(fromApp(id), /\.mjs$/)
  }
  assert.match(readFileSync(fromApp('#app/nuxt'), 'utf8'), /import ["']\.\/types\/augments\.mjs["']/)
  assert.match(readFileSync(fromApp('#app/nuxt').replace(/\.mjs$/, '.d.mts'), 'utf8'), /import ["']\.\/types\/augments\.mjs["']/)
  fromApp('./types/augments.mjs')
} finally {
  rmSync(consumer, { recursive: true, force: true })
}
