import { fileURLToPath } from 'node:url'
import { join, relative } from 'pathe'
import { x } from 'tinyexec'
import ts from 'typescript'
import { proxyCreateProgram } from '@volar/typescript'
import * as vue from '@vue/language-core'
import { beforeAll, describe, expect, it } from 'vitest'
import { copyFixture } from './fixture-copy'
import { isNitropack, runsOnceInMatrix } from './matrix'

const createProgram = proxyCreateProgram(ts, ts.createProgram, (ts, { options }) => {
  const { vueOptions } = vue.createParsedCommandLine(ts, ts.sys, options.configFilePath as string)
  return { languagePlugins: [vue.createVueLanguagePlugin(ts, options, vueOptions, id => id)] }
})

function formatDiagnostic (rootDir: string, diagnostic: ts.Diagnostic) {
  const message = `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`
  if (!diagnostic.file) {
    return message
  }
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
  return `${relative(rootDir, diagnostic.file.fileName)}:${line + 1}:${character + 1} ${message}`
}

describe.skipIf(!runsOnceInMatrix)('generated declarations', () => {
  let rootDir: string
  let buildDir: string

  beforeAll(async () => {
    rootDir = fileURLToPath(copyFixture('basic-types', 'generated-declarations'))
    buildDir = join(rootDir, '.nuxt')
    const r = await x('nuxt', ['prepare'], { nodeOptions: { cwd: rootDir } })
    expect(r.exitCode, r.stderr).toBe(0)
  }, 120_000)

  // under nitropack the generated `app` declarations declare `$fetch` twice, as nitropack's global and as an auto-import (TS2451)
  it.each(isNitropack ? ['node', 'server', 'shared'] : ['app', 'node', 'server', 'shared'])('typechecks with `skipLibCheck: false` in tsconfig.%s.json', (name) => {
    const configPath = join(buildDir, `tsconfig.${name}.json`)
    const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile)
    expect(error && formatDiagnostic(rootDir, error)).toBeUndefined()

    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, buildDir, { skipLibCheck: false }, configPath)
    expect(parsed.errors.map(error => formatDiagnostic(rootDir, error))).toEqual([])

    const program = createProgram({
      rootNames: parsed.fileNames,
      options: parsed.options,
      projectReferences: parsed.projectReferences,
      host: ts.createCompilerHost(parsed.options),
    })

    const checkedFiles: string[] = []
    const diagnostics = new Set<string>()
    for (const sourceFile of program.getSourceFiles()) {
      if (!sourceFile.fileName.startsWith(buildDir + '/') || sourceFile.fileName.includes('/node_modules/')) {
        continue
      }
      checkedFiles.push(sourceFile.fileName)
      for (const diagnostic of ts.getPreEmitDiagnostics(program, sourceFile)) {
        diagnostics.add(formatDiagnostic(rootDir, diagnostic))
      }
    }

    const entry = isNitropack && name === 'server' ? 'types/nitro-nuxt.d.ts' : `nuxt.${name === 'app' ? '' : `${name}.`}d.ts`
    expect(checkedFiles).toContain(join(buildDir, entry))
    expect([...diagnostics]).toEqual([])
  }, 120_000)
})
