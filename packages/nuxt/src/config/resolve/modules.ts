import type { NuxtOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { array, bool, objectOrEmpty, warnInvalid, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type ModuleOptions = Pick<NuxtOptions, 'components' | 'imports' | 'pages' | 'compiler' | 'unhead'>

export function resolveModuleOptions (input: RawConfig): ModuleOptions {
  return {
    components: resolveComponents(input.components),
    imports: resolveImports(input.imports),
    pages: resolvePages(input.pages),
    compiler: resolveCompiler(input.compiler),
    unhead: resolveUnhead(input.unhead),
  }
}

function resolveComponents (value: unknown): NuxtOptions['components'] {
  if (Array.isArray(value)) {
    return { dirs: value }
  }
  if (value === false) {
    return { dirs: [] }
  }
  const options = objectOrEmpty(value)
  return {
    ...options,
    dirs: options.dirs ?? [{ path: '~/components/global', global: true }, '~/components'],
  }
}

function resolveImports (value: unknown): NuxtOptions['imports'] {
  const imports = withDefaults('imports', value, {})
  return {
    ...imports,
    autoImport: bool('imports.autoImport', imports.autoImport, true),
    nativeInject: bool('imports.nativeInject', imports.nativeInject, false),
    scan: bool('imports.scan', imports.scan, true),
    global: bool('imports.global', imports.global, false),
    polyfills: bool('imports.polyfills', imports.polyfills, true),
    dirs: array('imports.dirs', imports.dirs),
    imports: array('imports.imports', imports.imports),
    presets: array('imports.presets', imports.presets),
    transform: withDefaults('imports.transform', imports.transform, {}),
  }
}

function resolvePages (value: unknown): NuxtOptions['pages'] {
  if (typeof value === 'boolean') {
    return { enabled: value }
  }
  const { enabled, pattern, ...pages } = withDefaults('pages', value, {})
  if (enabled != null && typeof enabled !== 'boolean') {
    warnInvalid('pages.enabled', enabled, 'a boolean')
  }
  if (pattern != null && typeof pattern !== 'string' && !Array.isArray(pattern)) {
    warnInvalid('pages.pattern', pattern, 'a string or an array of strings')
  }
  return {
    ...pages,
    ...typeof enabled === 'boolean' && { enabled },
    ...typeof pattern === 'string' && { pattern: [pattern] },
    ...Array.isArray(pattern) && { pattern: [...new Set(pattern)] },
  }
}

function resolveCompiler (value: unknown): NuxtOptions['compiler'] {
  const compiler = withDefaults('compiler', value, {})
  return {
    ...compiler,
    scan: bool('compiler.scan', compiler.scan, true),
  }
}

function resolveUnhead (value: unknown): NuxtOptions['unhead'] {
  const { legacy, ...unhead } = withDefaults('unhead', value, { vite: {} })
  if (legacy === true) {
    optionsDiagnostics.NUXT_B5013()
  }
  return {
    ...unhead,
    renderSSRHeadOptions: {
      omitLineBreaks: true,
      ...objectOrEmpty(unhead.renderSSRHeadOptions),
    },
  } as NuxtOptions['unhead']
}
