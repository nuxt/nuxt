import { createHash, randomBytes } from 'node:crypto'
import { existsSync, promises as fsp, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { basename, dirname, isAbsolute, join, normalize, parse, relative, resolve } from 'pathe'
import type { Nuxt, NuxtOptions, NuxtServerTemplate, NuxtTemplate, NuxtTypeTemplate, ResolvedNuxtTemplate, TSReference, VueTSConfig } from '@nuxt/schema'
import { defu } from 'defu'
import { klona } from 'klona'
import type { TSConfig } from 'pkg-types'
import { isGreaterThanOrEqual } from 'verkit'
import { readPackageJSON, resolvePackageJSON } from './internal/package-json.ts'
import { resolvePackageDeclaration } from './internal/package-declaration.ts'
import { resolveModulePath } from 'exsolve'
import { captureStackTrace } from 'errx'

import { DEFAULT_JS_FILE_EXTENSIONS } from './constants.ts'
import { distDirURL, filterInPlace } from './utils.ts'
import { directoryToURL } from './internal/esm.ts'
import { isWithinDir } from './internal/paths.ts'
import { resolveDeclarationPathSync } from './types.ts'
import { getDirectory, resolveModuleEntryPath } from './module/install.ts'
import { runWithNuxtContext, tryUseNuxt, useNuxt } from './context.ts'
import { kitDiagnostics } from './diagnostics/kit-api.ts'
import { resolveAlias, resolveNuxtModule } from './resolve.ts'
import { getLayerDirectories } from './layers.ts'
import type { LayerDirectories } from './layers.ts'

/**
 * Renders given template during build into the virtual file system (and optionally to disk in the project `buildDir`)
 */
export function addTemplate<T> (_template: NuxtTemplate<T> | string): ResolvedNuxtTemplate<T> {
  const nuxt = useNuxt()

  const template = normalizeTemplate(_template)

  // Remove any existing template with the same destination path
  filterInPlace(nuxt.options.build.templates, p => (p.dst || normalizeTemplate(p).dst) !== template.dst)

  try {
    const distDir = distDirURL.toString()
    const { source } = captureStackTrace().find(e => e.source && !isWithinDir(e.source, distDir)) ?? {}
    if (source) {
      const path = normalize(fileURLToPath(source))
      if (existsSync(path)) {
        template._path = path
      }
    }
  } catch {
    // ignore errors as this is an additive feature
  }

  nuxt.options.build.templates.push(template)

  return template
}

/**
 * Adds a virtual file that can be used within the server build.
 */
export function addServerTemplate (template: NuxtServerTemplate): NuxtServerTemplate {
  const nuxt = useNuxt()
  // a host without `_serverTemplates` predates them, and reads its Nitro config instead
  const templates = (nuxt.options._serverTemplates as NuxtOptions['_serverTemplates'] | undefined) ?? (nuxt.options.nitro.virtual ||= {})
  templates[template.filename] = template.getContents

  return template
}

/**
 * Renders given types during build to disk in the project `typesDir`
 * and register them as types.
 *
 * You can pass a second context object to specify in which context the type should be added.
 *
 * If no context object is passed, then it will only be added to the nuxt context.
 */
export function addTypeTemplate<T> (_template: NuxtTypeTemplate<T>, context?: { nitro?: boolean, nuxt?: boolean, node?: boolean, shared?: boolean }): ResolvedNuxtTemplate<T> {
  const nuxt = useNuxt()

  const template = addTemplate(_template)

  if (!template.filename.endsWith('.d.ts')) {
    throw kitDiagnostics.NUXT_B8007({ template: template.filename }, { method: 'error' })
  }

  if (!context || context.nuxt) {
    nuxt.hook('prepare:types', (payload) => {
      payload.references ||= []
      payload.references.push({ path: template.dst })
    })
  }
  if (context?.node) {
    nuxt.hook('prepare:types', (payload) => {
      payload.nodeReferences ||= []
      payload.nodeReferences.push({ path: template.dst })
    })
  }
  if (context?.shared) {
    nuxt.hook('prepare:types', (payload) => {
      payload.sharedReferences ||= []
      payload.sharedReferences.push({ path: template.dst })
    })
  }

  if (!context || context.nuxt || context.shared) {
    // expose global types to vue compiler
    nuxt.options.vite.vue = defu(nuxt.options.vite.vue, {
      script: {
        globalTypeFiles: [template.dst],
      },
    })
  }

  if (context?.nitro) {
    nuxt.hook('nitro:prepare:types', (payload) => {
      payload.references ||= []
      payload.references.push({ path: template.dst })
    })
  }

  return template
}

// `-` is stripped so the digest is safe to embed in an identifier as well as a filename.
function hashPath (path: string) {
  return createHash('sha256').update(path).digest('base64url').slice(0, 10).replace(/-/g, '_')
}

/**
 * Normalize a nuxt template object
 */
export function normalizeTemplate<T> (template: NuxtTemplate<T> | string, buildDir?: string): ResolvedNuxtTemplate<T> {
  if (!template) {
    throw kitDiagnostics.NUXT_B8008({ template: JSON.stringify(template) }, { method: 'error' })
  }

  if (typeof template === 'string') {
    template = { src: template }
  } else {
    template = { ...template }
  }

  if (template.src) {
    if (!existsSync(template.src)) {
      throw kitDiagnostics.NUXT_B8009({ template: template.src }, { method: 'error' })
    }
    if (!template.filename) {
      const srcPath = parse(template.src)
      template.filename = (template as any).fileName || `${basename(srcPath.dir)}.${srcPath.name}.${hashPath(template.src)}${srcPath.ext}`
    }
  }

  if (!template.src && !template.getContents) {
    throw kitDiagnostics.NUXT_B8010({ template: template.filename || template.src || JSON.stringify(template) }, { method: 'error' })
  }

  if (!template.filename) {
    throw kitDiagnostics.NUXT_B8011({ template: JSON.stringify(template) }, { method: 'error' })
  }

  if (template.filename.endsWith('.d.ts') || template.filename.endsWith('.d.mts') || template.filename.endsWith('.d.cts')) {
    template.write = true
  }

  template.dst ||= resolve(buildDir ?? useNuxt().options.buildDir, template.filename)

  return template as ResolvedNuxtTemplate<T>
}

/**
 * Trigger rebuilding Nuxt templates
 *
 * You can pass a filter within the options to selectively regenerate a subset of templates.
 */
export async function updateTemplates (options?: { filter?: (template: ResolvedNuxtTemplate<any>) => boolean }): Promise<void> {
  await tryUseNuxt()?.hooks.callHook('builder:generateApp', options)
}

interface LayerPaths {
  nuxt: string[]
  server: string[]
  node: string[]
  shared: string[]
  sharedDeclarations: string[]
  globalDeclarations: string[]
}

function moduleFileGlobs (dir: string, extensions: string[]): string[] {
  return extensions.map(ext => join(dir, `*${ext}`))
}

export function resolveLayerPaths (dirs: LayerDirectories, projectBuildDir: string, extensions: string[] = DEFAULT_JS_FILE_EXTENSIONS): LayerPaths {
  const relativeRootDir = relativeWithDot(projectBuildDir, dirs.root)
  const relativeSrcDir = relativeWithDot(projectBuildDir, dirs.app)
  const relativeModulesDir = relativeWithDot(projectBuildDir, dirs.modules)
  const relativeSharedDir = relativeWithDot(projectBuildDir, dirs.shared)
  const relativeServerDir = relativeWithDot(projectBuildDir, dirs.server)
  return {
    nuxt: [
      join(relativeSrcDir, '**/*'),
      join(relativeModulesDir, `*/runtime/**/*`),
      join(relativeRootDir, `test/nuxt/**/*`),
      join(relativeRootDir, `tests/nuxt/**/*`),
      join(relativeRootDir, `layers/*/app/**/*`),
      join(relativeRootDir, `layers/*/modules/*/runtime/**/*`),
    ],
    server: [
      join(relativeServerDir, `**/*`),
      join(relativeModulesDir, `*/runtime/server/**/*`),
      join(relativeRootDir, `layers/*/server/**/*`),
      join(relativeRootDir, `layers/*/modules/*/runtime/server/**/*`),
    ],
    node: [
      ...moduleFileGlobs(relativeModulesDir, extensions),
      join(relativeRootDir, `nuxt.config.*`),
      join(relativeRootDir, `.config/nuxt.*`),
      join(relativeRootDir, `layers/*/nuxt.config.*`),
      join(relativeRootDir, `layers/*/.config/nuxt.*`),
      ...moduleFileGlobs(join(relativeRootDir, 'layers/*/modules'), extensions),
      ...moduleFileGlobs(join(relativeRootDir, 'layers/*/modules/*'), extensions),
    ],
    shared: [
      join(relativeSharedDir, `**/*`),
      join(relativeModulesDir, `*/shared/**/*`),
      join(relativeRootDir, `layers/*/shared/**/*`),
    ],
    sharedDeclarations: [
      join(relativeSharedDir, `**/*.d.ts`),
      join(relativeModulesDir, `*/shared/**/*.d.ts`),
      join(relativeRootDir, `layers/*/shared/**/*.d.ts`),
    ],
    globalDeclarations: [
      join(relativeRootDir, `*.d.ts`),
      join(relativeRootDir, `layers/*/*.d.ts`),
    ],
  }
}

function getPathSubstitution (absolutePath: string, buildDir: string): string {
  return relativeWithDot(buildDir, resolveDeclarationPathSync(absolutePath))
}

// Ordered by how specific the declaration is, so a hand-written `.d.ts` wins over the source it
// describes, and TypeScript sources win over emitted JavaScript.
const TS_PATH_TARGET_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

// Extensions an `include` glob such as `**/*` matches on its own (`.js` variants are matched
// because we always set `allowJs`).
const TS_MATCHED_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'])

const DECLARATION_FILE_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts']

/**
 * Rewrite an `include` entry so it names `extension` explicitly, or return `undefined` when the
 * entry already targets specific files.
 */
function withExplicitExtension (entry: string, extension: string): string | undefined {
  if (entry === '**/*' || entry.endsWith('/**/*')) {
    return entry + extension
  }
  if (entry.includes('*') || basename(entry).includes('.')) {
    return undefined
  }
  // directories are expanded by TypeScript to the extensions it recognises
  return join(entry, '**/*' + extension)
}

const NODE_MODULES_RE = /(?:^|\/)node_modules(?:\/|$)/
const GLOB_RE = /[*?]/

/** Everything before the first wildcard segment of an `include` or `exclude` entry. */
function staticRoot (entry: string): string {
  const index = entry.search(GLOB_RE)
  return index === -1 ? entry : entry.slice(0, entry.lastIndexOf('/', index))
}

/**
 * Remove the `candidates` from `config.exclude` that no `include` entry can reach.
 *
 * TypeScript does not expand a wildcard into `node_modules`, so files there are matched only by an
 * `include` entry that names the path. Paths are compared in lower case, as TypeScript matches
 * them case-insensitively on case-insensitive file systems.
 */
function pruneDependencyExcludes (config: TSConfig, candidates: Set<string>, userExclude: string[], typesDir: string): void {
  if (!config.exclude || !candidates.size) {
    return
  }

  const includeRoots: string[] = []
  for (const entry of config.include ?? []) {
    const absolute = resolve(typesDir, entry).toLowerCase()
    if (NODE_MODULES_RE.test(absolute)) {
      // the trailing slash marks a directory: a literal entry can also name a file
      includeRoots.push(GLOB_RE.test(absolute) ? withTrailingSlash(staticRoot(absolute)) : absolute)
    }
  }

  config.exclude = config.exclude.filter((entry) => {
    if (!candidates.has(entry) || userExclude.includes(entry)) {
      return true
    }
    const excludeRoot = staticRoot(resolve(typesDir, entry).toLowerCase())
    // `dir/*.ext` covers only the files directly inside `dir`
    const isShallow = GLOB_RE.test(entry)
    return includeRoots.some((includeRoot) => {
      if (isWithinDir(excludeRoot, includeRoot)) {
        return true
      }
      return isWithinDir(includeRoot, excludeRoot) && (!isShallow || !includeRoot.slice(excludeRoot.length + 1).includes('/'))
    })
  })
}

function statSafe (path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}

function isFile (path: string): boolean {
  return statSafe(path)?.isFile() ?? false
}

/**
 * Resolve an extensionless `paths` target to the file TypeScript should load for it.
 *
 * `bundler` resolution retries a fixed set of extensions when a substitution is extensionless,
 * but the `node` environment is resolved as `nodenext`, which does not: the target has to name a
 * real file. Returns `undefined` when nothing matches, leaving the target untouched.
 */
function resolveExtensionlessTarget (absolutePath: string): string | undefined {
  for (const extension of TS_PATH_TARGET_EXTENSIONS) {
    const candidate = absolutePath + extension
    if (isFile(candidate)) {
      return candidate
    }
  }
  return undefined
}

/**
 * `paths` entries for an alias to a directory. TypeScript does not try `.d.mts` for an
 * extensionless substitution or a directory index, so a directory holding them also falls back to
 * the declaration file and the declaration index.
 */
function directoryPaths (alias: string, absolutePath: string, relativePath: string, dMtsCache: Map<string, boolean>): Record<string, string[]> {
  let hasDMts = dMtsCache.get(absolutePath)
  if (hasDMts === undefined) {
    try {
      hasDMts = readdirSync(absolutePath).some(entry => entry.endsWith('.d.mts'))
    } catch {
      hasDMts = false
    }
    dMtsCache.set(absolutePath, hasDMts)
  }
  if (!hasDMts) {
    return { [alias]: [relativePath], [`${alias}/*`]: [`${relativePath}/*`] }
  }
  return {
    [alias]: [relativePath, `${relativePath}/index.d.mts`],
    [`${alias}/*`]: [`${relativePath}/*`, `${relativePath}/*.d.mts`, `${relativePath}/*/index.d.mts`],
  }
}

// Exclude bridge alias types to support Volar
const excludedAlias = [/^@vue\/.*$/, /^#internal\/nuxt/]

const CONTENT_MAPPER = '@vue/content-mapper'

// Left out of the server tsconfig: these resolve only in the app environment.
const appOnlyAlias = [/^@vue\/.*$/, 'vue', /vue-router/, 'vite/client', 'vue-demi', /^#app/, /^#imports/]

interface GenerateTypesReturn {
  declaration: string
  sharedTsConfig: TSConfig
  sharedDeclaration: string
  nodeTsConfig: TSConfig
  nodeDeclaration: string
  serverTsConfig: TSConfig
  serverDeclaration: string
  tsConfig: VueTSConfig
  legacyTsConfig: VueTSConfig
}
export async function _generateTypes (nuxt: Nuxt): Promise<GenerateTypesReturn> {
  // `typesDir` is resolved by the schema; the fallback is for hand-constructed options
  const typesDir = nuxt.options.typesDir || nuxt.options.buildDir

  const include = new Set<string>(['./nuxt.d.ts'])
  const nodeInclude = new Set<string>(['./nuxt.node.d.ts'])
  const sharedInclude = new Set<string>(['./nuxt.shared.d.ts'])
  const serverInclude = new Set<string>(['./nuxt.server.d.ts'])
  const legacyInclude = new Set<string>([...include, ...nodeInclude])

  const exclude = new Set<string>()
  const nodeExclude = new Set<string>()
  const sharedExclude = new Set<string>()
  const serverExclude = new Set<string>()
  const legacyExclude = new Set<string>()

  if (nuxt.options.typescript.includeWorkspace && nuxt.options.workspaceDir !== nuxt.options.srcDir) {
    include.add(join(relative(typesDir, nuxt.options.workspaceDir), '**/*'))
    legacyInclude.add(join(relative(typesDir, nuxt.options.workspaceDir), '**/*'))
  }

  const layerDirs = getLayerDirectories(nuxt)

  const sourceDirs = layerDirs.map(layer => layer.app)

  // node_modules folders
  for (const dir of nuxt.options.modulesDir) {
    // we only need to exclude node_modules directories if they are
    // being included automatically by being inside the source directory
    if (!sourceDirs.some(srcDir => isWithinDir(dir, srcDir))) {
      exclude.add(relativeWithDot(typesDir, dir))
    }
    nodeExclude.add(relativeWithDot(typesDir, dir))
    serverExclude.add(relativeWithDot(typesDir, dir))
    legacyExclude.add(relativeWithDot(typesDir, dir))
  }

  // nitro generate output: https://github.com/nuxt/nuxt/blob/main/packages/nitro-server/src/index.ts
  // + nitro generate .data in development when kv storage is used
  for (const dir of ['dist', '.data']) {
    exclude.add(relativeWithDot(typesDir, resolve(nuxt.options.rootDir, dir)))
    nodeExclude.add(relativeWithDot(typesDir, resolve(nuxt.options.rootDir, dir)))
    serverExclude.add(relativeWithDot(typesDir, resolve(nuxt.options.rootDir, dir)))
    legacyExclude.add(relativeWithDot(typesDir, resolve(nuxt.options.rootDir, dir)))
  }

  const rootDirWithSlash = withTrailingSlash(nuxt.options.rootDir)
  for (const dirs of layerDirs) {
    const rootGlob = join(relativeWithDot(typesDir, dirs.root), '**/*')
    const paths = resolveLayerPaths(dirs, typesDir, nuxt.options.extensions)
    for (const path of paths.nuxt) {
      include.add(path)
      legacyInclude.add(path)
      if (path !== rootGlob) {
        nodeExclude.add(path)
      }
    }
    for (const path of paths.server) {
      serverInclude.add(path)
      exclude.add(path)
      nodeExclude.add(path)
      legacyExclude.add(path)
    }
    for (const path of paths.node) {
      nodeInclude.add(path)
      legacyInclude.add(path)
      exclude.add(path)
    }
    for (const path of paths.shared) {
      legacyInclude.add(path)
      sharedInclude.add(path)
      serverInclude.add(path)
    }
    for (const path of paths.sharedDeclarations) {
      include.add(path)
    }
    for (const path of paths.globalDeclarations) {
      include.add(path)
      legacyInclude.add(path)
      sharedInclude.add(path)
      serverInclude.add(path)
    }
  }

  const moduleEntryPaths: string[] = []
  const declarationFiles = new Set<string>()
  for (const m of nuxt.options._installedModules) {
    const path = m.meta?.rawPath || m.entryPath
    if (!path) { continue }

    const directory = getDirectory(path)
    moduleEntryPaths.push(directory)

    // no include reaches a module registered by a path outside the project root, so the declarations
    // named after its entry are listed as files instead
    const resolvedPath = resolveAlias(path, nuxt.options.alias)
    if (resolvedPath[0] !== '.' && !isAbsolute(resolvedPath)) { continue }
    const entry = resolveModuleEntryPath(m.entryPath || path, nuxt)
    if (entry.includes('node_modules') || entry.startsWith(rootDirWithSlash)) { continue }
    const { dir: entryDir, name } = parse(entry)
    for (const dir of [entryDir, join(entryDir, 'dist')]) {
      for (const extension of DECLARATION_FILE_EXTENSIONS) {
        const declaration = join(dir, `${name}${extension}`)
        if (isFile(declaration)) {
          declarationFiles.add(relativeWithDot(typesDir, declaration))
        }
      }
    }
  }

  const modulePaths = await runWithNuxtContext(nuxt, () => resolveNuxtModule(rootDirWithSlash, moduleEntryPaths))

  const dependencyExcludes = new Set<string>()
  const serverDependencyExcludes = new Set<string>()

  for (const path of modulePaths) {
    const isDependency = NODE_MODULES_RE.test(path)
    const relative = relativeWithDot(typesDir, path)
    const sourceGlobs = moduleFileGlobs(relative, nuxt.options.extensions)
    const entryGlobs = [...sourceGlobs, ...moduleFileGlobs(join(relative, 'dist'), nuxt.options.extensions)]
    const isWithinRoot = path.startsWith(rootDirWithSlash)
    if (!path.includes('node_modules')) {
      // module entry files belong to the node program, and a module under the project root also
      // contributes its runtime directories to the app program
      for (const glob of sourceGlobs) {
        nodeInclude.add(glob)
      }
      if (isWithinRoot) {
        include.add(join(relative, 'runtime'))
        include.add(join(relative, 'dist/runtime'))
      }
    }

    legacyInclude.add(join(relative, 'runtime'))
    legacyInclude.add(join(relative, 'dist/runtime'))

    nodeExclude.add(join(relative, 'runtime'))
    nodeExclude.add(join(relative, 'dist/runtime'))

    serverInclude.add(join(relative, 'runtime/server'))
    serverInclude.add(join(relative, 'dist/runtime/server'))

    for (const entry of [join(relative, 'runtime/server'), join(relative, 'dist/runtime/server'), ...entryGlobs]) {
      exclude.add(entry)
      if (isDependency) {
        dependencyExcludes.add(entry)
      }
    }
    for (const glob of entryGlobs) {
      serverExclude.add(glob)
      if (isDependency) {
        serverDependencyExcludes.add(glob)
      }
    }
    legacyExclude.add(join(relative, 'runtime/server'))
    legacyExclude.add(join(relative, 'dist/runtime/server'))
  }

  // TypeScript matches `include` globs only against extensions it recognises.
  const extraExtensions = nuxt.options.extensions.filter(extension => !TS_MATCHED_EXTENSIONS.has(extension))
  for (const entries of [include, legacyInclude]) {
    for (const entry of [...entries]) {
      for (const extension of extraExtensions) {
        const withExtension = withExplicitExtension(entry, extension)
        if (withExtension) {
          entries.add(withExtension)
        }
      }
    }
  }

  const nestedModulesDirs: string[] = []
  for (const dir of nuxt.options.modulesDir.toSorted()) {
    const withSlash = withTrailingSlash(dir)
    if (nestedModulesDirs.every(d => !d.startsWith(withSlash))) {
      nestedModulesDirs.push(withSlash)
    }
  }

  let hasTypescriptVersionWithModulePreserve
  for (const parent of nestedModulesDirs) {
    hasTypescriptVersionWithModulePreserve ??= await readPackageJSON('typescript', { parent })
      .then(r => r?.version && isGreaterThanOrEqual(r.version, '5.4.0'))
      .catch(() => undefined)
  }
  hasTypescriptVersionWithModulePreserve ??= true

  const useDecorators = Boolean(nuxt.options.experimental?.decorators)

  const isV5OrHigher = (nuxt.options.future?.compatibilityVersion ?? 4) >= 5

  const userExclude = [...(nuxt.options.typescript?.tsConfig?.exclude ?? []), ...(nuxt.options.typescript?.appTsConfig?.exclude ?? [])]

  // https://www.totaltypescript.com/tsconfig-cheat-sheet
  const baseTsConfig = defu(nuxt.options.typescript?.tsConfig, {
    compilerOptions: {
      /* Base options: */
      esModuleInterop: true,
      skipLibCheck: true,
      target: 'ESNext',
      allowJs: true,
      allowImportingTsExtensions: true,
      resolveJsonModule: true,
      moduleDetection: 'force',
      isolatedModules: true,
      verbatimModuleSyntax: true,
      allowArbitraryExtensions: true,
      /* Strictness */
      strict: nuxt.options.typescript?.strict ?? true,
      noUncheckedIndexedAccess: true,
      forceConsistentCasingInFileNames: true,
      noImplicitOverride: true,
      ...isV5OrHigher
        ? {
            noUncheckedSideEffectImports: true,
          }
        : {},
      /* Decorator support */
      ...useDecorators
        ? {
            experimentalDecorators: false,
          }
        : {},
      /* If NOT transpiling with TypeScript: */
      module: hasTypescriptVersionWithModulePreserve ? 'preserve' : 'ESNext',
      noEmit: true,
      /* If your code runs in the DOM: */
      lib: [
        'ESNext',
        ...useDecorators ? ['esnext.decorators'] : [],
        'dom',
        'dom.iterable',
        'webworker',
      ],
      libReplacement: false,
      /* JSX support for Vue */
      jsx: 'preserve',
      jsxImportSource: 'vue',
      /* remove auto-scanning for types */
      types: [],
      /* add paths object for filling-in later */
      paths: {},
      /* Possibly consider removing the following in future */
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      moduleResolution: nuxt.options.future?.typescriptBundlerResolution || (nuxt.options.experimental as any)?.typescriptBundlerResolution ? 'Bundler' : 'Node', /* implied by module: preserve */
      useDefineForClassFields: true, /* implied by target: es2022+ */
      noImplicitThis: true, /* enabled with `strict` */
      allowSyntheticDefaultImports: true,
    },
    include: [...include],
    ...(declarationFiles.size > 0 ? { files: [...declarationFiles] } : {}),
    exclude: [...exclude],
  } satisfies TSConfig) as TSConfig

  const tsConfig: VueTSConfig = defu(nuxt.options.typescript?.appTsConfig, baseTsConfig, {
    compilerOptions: { tsBuildInfoFile: tsBuildInfoFile('tsconfig.app') },
  } satisfies TSConfig)

  // `baseTsConfig.compilerOptions` already merges the user's global `typescript.tsConfig` with
  // Nuxt's defaults. The `node` and `shared` environments load `nuxt.config` and modules, so
  // they inherit that baseline minus the app-only (DOM/Vue) options, and always emit nothing,
  // scan no ambient types, and start from empty `paths` (filled in below).
  const appOnlyCompilerOptions = ['lib', 'libReplacement', 'jsx', 'jsxImportSource', 'noUncheckedSideEffectImports', 'experimentalDecorators'] as const
  const nonAppCompilerOptions = (configName: string): NonNullable<TSConfig['compilerOptions']> => {
    const compilerOptions = { tsBuildInfoFile: tsBuildInfoFile(configName), ...baseTsConfig.compilerOptions }
    for (const key of appOnlyCompilerOptions) {
      delete compilerOptions[key]
    }
    return { ...compilerOptions, noEmit: true, types: [], paths: {} }
  }

  // This describes the environment where we load `nuxt.config.ts` (and modules).
  const nodeTsConfig: TSConfig = defu(nuxt.options.typescript?.nodeTsConfig, {
    compilerOptions: {
      ...nonAppCompilerOptions('tsconfig.node'),
      ...isV5OrHigher
        ? {
            module: 'nodenext',
            moduleResolution: 'nodenext',
            erasableSyntaxOnly: true,
          }
        : {},
    },
    include: [...nodeInclude],
    exclude: [...nodeExclude],
  } satisfies TSConfig)

  // This describes the environment where we load `nuxt.config.ts` (and modules)
  const sharedTsConfig: TSConfig = defu(nuxt.options.typescript?.sharedTsConfig, {
    compilerOptions: nonAppCompilerOptions('tsconfig.shared'),
    include: [...sharedInclude],
    exclude: [...sharedExclude],
  } satisfies TSConfig)

  // The environment the configured `server.builder` bundles for, in the parts holding for any
  // server runtime. The builder contributes what its own needs through `prepare:types`.
  const serverTsConfig = defu(nuxt.options.typescript?.serverTsConfig, {
    compilerOptions: {
      ...nonAppCompilerOptions('tsconfig.server'),
      // bundled and web-standard rather than DOM-bound
      lib: ['ESNext', 'webworker', 'dom.iterable'],
      moduleResolution: 'Bundler',
    },
    include: [...serverInclude],
    exclude: [...serverExclude],
  } satisfies TSConfig) as TSConfig

  const aliases: Record<string, string> = nuxt.options.alias

  // TODO: remove support for baseUrl in nuxt v5
  const baseUrl = isV5OrHigher
    ? undefined
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    : tsConfig.compilerOptions!.baseUrl
  const basePath = baseUrl ? resolve(typesDir, baseUrl) : typesDir

  tsConfig.compilerOptions ||= {}
  tsConfig.compilerOptions.paths ||= {}
  tsConfig.include ||= []
  tsConfig.exclude ||= []

  // TypeScript 7.1 type-checks `.vue` files through this content mapper, TypeScript 6 and `vue-tsc` ignore the key
  const hasContentMapper = await Promise.all(nestedModulesDirs.map(parent => readPackageJSON(CONTENT_MAPPER, { parent }).then(pkg => !!pkg?.name, () => false))).then(r => r.some(Boolean))
  // entries are changed below and by `prepare:types` hooks, so copy the user's
  tsConfig.contentMappers &&= klona(tsConfig.contentMappers)
  if (hasContentMapper && !tsConfig.contentMappers?.some(mapper => mapper.package === CONTENT_MAPPER)) {
    tsConfig.contentMappers = [...tsConfig.contentMappers || [], { package: CONTENT_MAPPER, extensions: ['.vue'] }]
  }

  serverTsConfig.compilerOptions ||= {}
  serverTsConfig.compilerOptions.paths ||= {}

  // TODO: remove support for baseUrl in nuxt v5
  const serverBaseUrl = isV5OrHigher
    ? undefined
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    : serverTsConfig.compilerOptions.baseUrl ?? baseUrl
  const serverBasePath = serverBaseUrl ? resolve(typesDir, serverBaseUrl) : typesDir

  const importPaths = nuxt.options.modulesDir.map(d => directoryToURL(d))
  const dMtsCache = new Map<string, boolean>()

  for (const alias in aliases) {
    if (excludedAlias.some(re => re.test(alias))) {
      continue
    }
    const inServer = !appOnlyAlias.some(pattern => typeof pattern === 'string' ? alias === pattern : pattern.test(alias))
    let absolutePath = resolve(basePath, aliases[alias]!)
    let stats = statSafe(absolutePath)
    if (!stats) {
      const resolvedModule = resolveModulePath(aliases[alias]!, {
        try: true,
        from: importPaths,
        extensions: [...nuxt.options.extensions, '.d.ts', '.d.mts', '.d.cts'],
      })
      if (resolvedModule) {
        absolutePath = resolvedModule
        stats = statSafe(resolvedModule)
      }
    }

    const serverAbsolutePath = serverBasePath === basePath
      ? absolutePath
      : resolve(serverBasePath, aliases[alias]!)

    const relativePath = relativeWithDot(typesDir, absolutePath)
    const serverRelativePath = relativeWithDot(typesDir, serverAbsolutePath)
    if (stats?.isDirectory() || aliases[alias]!.endsWith('/')) {
      Object.assign(tsConfig.compilerOptions.paths, directoryPaths(alias, absolutePath, relativePath, dMtsCache))
      if (inServer) {
        Object.assign(serverTsConfig.compilerOptions.paths, directoryPaths(alias, serverAbsolutePath, serverRelativePath, dMtsCache))
      }
    } else {
      // a bare specifier that did not resolve has no path to substitute, and TypeScript rejects
      // non-relative `paths` values in a config without `baseUrl`
      if (!stats && !isAbsolute(aliases[alias]!) && !aliases[alias]!.startsWith('.')) {
        continue
      }

      const path = stats?.isFile()
        ? getPathSubstitution(absolutePath, typesDir)
        // non-existent file probably shouldn't be resolved
        : aliases[alias]!

      tsConfig.compilerOptions.paths[alias] = [path]
      if (inServer) {
        serverTsConfig.compilerOptions.paths[alias] = [
          serverBasePath === basePath
            ? path
            : stats?.isFile() ? getPathSubstitution(serverAbsolutePath, typesDir) : aliases[alias]!,
        ]
      }
    }
  }

  const references: TSReference[] = []
  const nodeReferences: TSReference[] = []
  const sharedReferences: TSReference[] = []
  const serverReferences: TSReference[] = []

  // This adds types of all modules
  const moduleEntries = [
    ...nuxt.options.modules.map(module => [module, false] as const),
    ...nuxt.options._modules.map(module => [module, true] as const),
  ]
  const moduleTypes = await Promise.all(moduleEntries.map(async ([module, isInternal]) => {
    const id = Array.isArray(module) ? module[0] : module
    if (typeof id !== 'string') { return }

    const resolvedId = resolveAlias(id, nuxt.options.alias)
    // a module registered by path is covered by the generated `include`, unless the path names an installed package
    const isPath = resolvedId[0] === '.' || isAbsolute(resolvedId)
    if (isPath && !NODE_MODULES_RE.test(resolvedId)) { return }

    for (const parent of nestedModulesDirs) {
      // an aliased module id does not resolve as a package, so look its package up from the path it resolves to
      const pkg = await readPackageJSON(isPath ? resolvedId : id, { parent }).catch(() => null)
      if (pkg?.name) {
        const specifier = isPath ? pkg.name : id
        if (!isInternal && !resolvePackageJSON(specifier, { parent: withTrailingSlash(typesDir), try: true })) {
          const from = isPath ? dirname(resolve(nuxt.options.rootDir, resolvedId)) : nuxt.options.modulesDir
          const declaration = await resolvePackageDeclaration(specifier, from)
            ?? (specifier !== pkg.name ? await resolvePackageDeclaration(pkg.name, from) : undefined)
          if (declaration) {
            return { path: declaration } satisfies TSReference
          }
        }
        return { types: pkg.name } satisfies TSReference
      }
    }

    if (!isPath) { return { types: id } satisfies TSReference }
  }))
  for (const reference of moduleTypes) {
    if (reference) {
      nodeReferences.push(reference)
      references.push(reference)
    }
  }

  const declarations: string[] = []

  await nuxt.callHook('prepare:types', { references, declarations, tsConfig, nodeTsConfig, nodeReferences, sharedTsConfig, sharedReferences, serverTsConfig, serverReferences })

  pruneDependencyExcludes(tsConfig, dependencyExcludes, userExclude, typesDir)
  pruneDependencyExcludes(serverTsConfig, serverDependencyExcludes, nuxt.options.typescript?.serverTsConfig?.exclude ?? [], typesDir)

  // Legacy tsConfig for backward compatibility
  const legacyTsConfig: VueTSConfig = defu({}, {
    ...tsConfig,
    compilerOptions: {
      ...tsConfig.compilerOptions,
      tsBuildInfoFile: nuxt.options.typescript?.tsConfig?.compilerOptions?.tsBuildInfoFile ?? tsBuildInfoFile('tsconfig'),
    },
    include: [...tsConfig.include, ...legacyInclude],
    exclude: [...userExclude, ...legacyExclude],
    ...(tsConfig.contentMappers && { contentMappers: klona(tsConfig.contentMappers) }),
  })

  // layer directories containing the project root would match every alias, so we ignore them
  const nonRootLayerDirs = layerDirs
    .map(dirs => dirs.root)
    .filter(root => !isWithinDir(rootDirWithSlash, root))

  const resolvedAbsolutePathCache = new Map<string, string>()

  function resolveAbsolutePathTarget (path: string): string {
    const cached = resolvedAbsolutePathCache.get(path)
    if (cached !== undefined) {
      return cached
    }
    const stats = statSafe(path)
    let result: string
    if (stats?.isFile()) {
      result = getPathSubstitution(path, typesDir)
    } else {
      // A declaration file next to the target wins over a directory of the same name, which is
      // how `#app/types` resolves to `types.ts` rather than the `types/` directory beside it.
      const resolved = resolveExtensionlessTarget(path)
      result = relativeWithDot(typesDir, resolved ?? path)
    }
    resolvedAbsolutePathCache.set(path, result)
    return result
  }

  function resolveConfig (tsConfig: TSConfig, declarationEntry: string) {
    if (isV5OrHigher) {
      Reflect.deleteProperty(tsConfig.compilerOptions!, 'baseUrl')
    }

    tsConfig.compilerOptions!.paths ||= {}
    for (const alias in tsConfig.compilerOptions!.paths) {
      const paths = tsConfig.compilerOptions!.paths[alias]!
      tsConfig.compilerOptions!.paths[alias] = [...new Set(paths.map((path: string) => {
        if (!isAbsolute(path)) { return path }
        return resolveAbsolutePathTarget(path)
      }))]
    }

    tsConfig.compilerOptions!.paths = sortTsPaths(
      tsConfig.compilerOptions!.paths,
      nonRootLayerDirs,
      typesDir,
      nuxt.options.typescript?.hoist ?? [],
    )

    // the generated declaration must be the first root file for its globals to take precedence, and
    // `files` are loaded before anything matched by `include`
    tsConfig.include = [...new Set([declarationEntry, ...tsConfig.include!.map(p => isAbsolute(p) ? relativeWithDot(typesDir, p) : p)])]
    if (tsConfig.files?.length) {
      tsConfig.files = [...new Set([declarationEntry, ...tsConfig.files.map(p => isAbsolute(p) ? relativeWithDot(typesDir, p) : p)])]
    }
    tsConfig.exclude = [...new Set(tsConfig.exclude!.map(p => isAbsolute(p) ? relativeWithDot(typesDir, p) : p))]
  }

  resolveConfig(tsConfig, './nuxt.d.ts')
  resolveConfig(nodeTsConfig, './nuxt.node.d.ts')
  resolveConfig(sharedTsConfig, './nuxt.shared.d.ts')
  resolveConfig(serverTsConfig, './nuxt.server.d.ts')
  resolveConfig(legacyTsConfig, './nuxt.d.ts')

  // Without `include`, `.vue` files in `node_modules` load as source instead of their `.d.vue.ts` declarations.
  // This runs after `prepare:types`, so the `include` additions of modules are final.
  for (const config of [tsConfig, legacyTsConfig]) {
    const mapper = config.contentMappers?.find(mapper => mapper.package === CONTENT_MAPPER)
    if (mapper) {
      mapper.include ||= [...config.include!]
    }
  }

  const renderDeclaration = (references: TSReference[], body: string[] = []) => [
    ...references.map(ref => renderReference(ref, typesDir)),
    ...body,
    '',
    'export {}',
    '',
  ].join('\n')

  return {
    declaration: renderDeclaration(references, declarations),
    sharedTsConfig,
    sharedDeclaration: renderDeclaration(sharedReferences),
    serverTsConfig,
    serverDeclaration: renderDeclaration(serverReferences),
    nodeTsConfig,
    nodeDeclaration: renderDeclaration(nodeReferences),
    tsConfig,
    legacyTsConfig,
  }
}

/**
 * Writes the generated `tsconfig` and declaration files to `typesDir`.
 *
 * When a production build uses a `buildDir` other than `typesDir`, existing files are left untouched.
 */
export async function writeTypes (nuxt: Nuxt): Promise<void> {
  const { tsConfig, nodeTsConfig, nodeDeclaration, declaration, legacyTsConfig, sharedDeclaration, sharedTsConfig, serverDeclaration, serverTsConfig } = await _generateTypes(nuxt)

  const typesDir = nuxt.options.typesDir || nuxt.options.buildDir

  const files: Record<string, TSConfig | string> = {
    'tsconfig.app.json': tsConfig,
    'tsconfig.json': legacyTsConfig,
    'tsconfig.node.json': nodeTsConfig,
    'tsconfig.shared.json': sharedTsConfig,
    'nuxt.d.ts': declaration,
    'nuxt.node.d.ts': nodeDeclaration,
    'nuxt.shared.d.ts': sharedDeclaration,
  }

  // nitro v2 writes a `tsconfig.server.json` of its own into the build directory, carrying the
  // auto-import types it generates, so ours is only written where nothing else claims the name
  if (nuxt.options._nitroMajor !== 2) {
    files['tsconfig.server.json'] = serverTsConfig
    files['nuxt.server.d.ts'] = serverDeclaration
  }

  const write = !nuxt.options._prepare && !nuxt.options.dev && typesDir !== nuxt.options.buildDir
    ? writeIfMissing
    : writeIfChanged

  await fsp.mkdir(typesDir, { recursive: true })
  await Promise.all(Object.entries(files).map(([file, contents]) =>
    write(resolve(typesDir, file), typeof contents === 'string' ? contents : JSON.stringify(contents, null, 2)),
  ))
}

/**
 * Types are regenerated on every start and are usually identical, so avoid
 * touching the files: an unchanged mtime keeps editors and `tsc --watch` from
 * redoing work they have already done.
 */
async function writeIfChanged (path: string, contents: string) {
  if (existsSync(path)) {
    const existing = await fsp.readFile(path, 'utf8').catch(() => undefined)
    if (existing === contents) { return }
  }
  await writeFileAtomic(path, contents)
}

async function writeIfMissing (path: string, contents: string) {
  if (existsSync(path)) { return }
  await writeFileAtomic(path, contents)
}

/**
 * Writes through a temporary file and a rename, so that processes reading the file at the same
 * time (editors, `tsc`, bundlers following `extends`) get either the previous or the new contents.
 */
async function writeFileAtomic (path: string, contents: string) {
  const tempPath = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await fsp.writeFile(tempPath, contents, { flag: 'wx' })
    for (let attempt = 0; ; attempt++) {
      try {
        await fsp.rename(tempPath, path)
        break
      } catch (error) {
        // on Windows a rename fails while another process holds either file open
        if (attempt === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code || '')) {
          throw error
        }
        await sleep(50 * (attempt + 1))
      }
    }
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Sort the paths in the tsconfig.json file, so
 * - Hoisted package paths stay at the top (`typescript.hoist`)
 * - Custom layer aliases follow, then generic `#layers/*` aliases
 * - Generic `~`/`@` aliases come after layer aliases
 * - `#build` alias is at the bottom (https://github.com/nuxt/nuxt/issues/30325)
 */
function sortTsPaths (paths: Record<string, string[]>, layerDirs: string[], buildDir: string, hoist: string[]) {
  const hoistKeys = new Set(hoist)
  const hoistPaths: Record<string, string[]> = {}
  const customLayerPaths: Record<string, string[]> = {}
  const genericLayerPaths: Record<string, string[]> = {}
  const otherPaths: Record<string, string[]> = {}
  const buildPaths: Record<string, string[]> = {}

  for (const pathKey in paths) {
    if (pathKey.startsWith('#build')) {
      buildPaths[pathKey] = paths[pathKey]!
      continue
    }

    if (isHoistPathKey(pathKey, hoistKeys)) {
      hoistPaths[pathKey] = paths[pathKey]!
      continue
    }

    if (layerDirs.length && paths[pathKey]!.some(target => isPathUnderLayerDirs(target, buildDir, layerDirs))) {
      if (pathKey.startsWith('#layers')) {
        genericLayerPaths[pathKey] = paths[pathKey]!
      } else {
        customLayerPaths[pathKey] = paths[pathKey]!
      }
    } else {
      otherPaths[pathKey] = paths[pathKey]!
    }
  }

  return {
    ...hoistPaths,
    ...customLayerPaths,
    ...genericLayerPaths,
    ...otherPaths,
    ...buildPaths,
  }
}

const PATH_WILDCARD_RE = /\/?\*$/
function isHoistPathKey (pathKey: string, hoistKeys: Set<string>) {
  return hoistKeys.has(pathKey.replace(PATH_WILDCARD_RE, ''))
}

function isPathUnderLayerDirs (target: string, buildDir: string, layerDirs: string[]) {
  const absolute = withTrailingSlash(resolve(buildDir, target.replace(PATH_WILDCARD_RE, '')))
  return layerDirs.some(dir => isWithinDir(absolute, dir))
}

function renderReference (ref: TSReference, baseDir: string) {
  const stuff = 'path' in ref
    ? `path="${isAbsolute(ref.path) ? relative(baseDir, ref.path) : ref.path}"`
    : `types="${ref.types}"`
  return `/// <reference ${stuff} />`
}

function tsBuildInfoFile (configName: string) {
  return `./cache/typecheck/${configName}.tsbuildinfo`
}

const RELATIVE_WITH_DOT_RE = /^([^.])/
function relativeWithDot (from: string, to: string) {
  const path = relative(from, to)
  // a path on another drive cannot be expressed relative to `from`
  return isAbsolute(path) ? path : path.replace(RELATIVE_WITH_DOT_RE, './$1') || '.'
}

function withTrailingSlash (dir: string) {
  return dir.replace(/[^/]$/, '$&/')
}
