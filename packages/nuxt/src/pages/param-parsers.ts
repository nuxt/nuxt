import { readFile } from 'node:fs/promises'
import { resolve } from 'pathe'
import { filename } from 'pathe/utils'
import { getLayerDirectories, resolveFiles } from '@nuxt/kit'
import { isRawParamParserSource } from 'vue-router/unplugin'
import type { ParamParserRegistry } from 'vue-router/unplugin'
import type { Nuxt } from 'nuxt/schema'

const PARSER_FILES = '*.{ts,js,mts,mjs}'
const DECLARATION_RE = /\.d\.[mc]?ts$/

/** The `params/` directory of each layer, from the highest priority to the lowest. */
export function getParamParsersDirs (nuxt: Nuxt): string[] {
  return getLayerDirectories(nuxt).map(dirs => resolve(dirs.app, 'params'))
}

/** Scans the `params/` directories: `app/params/date.ts` is the parser of `[when=date].vue`. */
export async function resolveParamParsers (nuxt: Nuxt): Promise<ParamParserRegistry> {
  const registry: ParamParserRegistry = new Map()
  // a higher priority layer overrides a parser
  for (const dir of getParamParsersDirs(nuxt).reverse()) {
    for (const filePath of await resolveFiles(dir, PARSER_FILES)) {
      if (DECLARATION_RE.test(filePath)) { continue }
      registry.set(filename(filePath)!, {
        filePath,
        isRaw: isRawParamParserSource(await readFile(filePath, 'utf8'), filePath),
      })
    }
  }
  return registry
}
