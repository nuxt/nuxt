import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'pathe'
import { glob } from 'tinyglobby'
import { kebabCase, pascalCase, splitByCase } from 'scule'
import { isIgnored, useNuxt } from '@nuxt/kit'
import { componentDiagnostics } from '@nuxt/kit/internal'
import { withTrailingSlash } from 'ufo'

import { QUOTE_RE, resolveComponentNameSegments } from '../core/utils/index.ts'
import { linkToAlias, resolveToAlias } from '../utils.ts'
import { reportScanProblem } from '../core/scan-problems.ts'
import type { ScanReporter } from '../core/scan-problems.ts'
import type { Component, ComponentsDir } from 'nuxt/schema'

const ISLAND_RE = /\.island(?:\.global)?$/
const GLOBAL_RE = /\.global(?:\.island)?$/
const COMPONENT_MODE_RE = /(?<=\.)(client|server)(?:\.global|\.island)*$/
const MODE_REPLACEMENT_RE = /(?:\.(?:client|server))?(?:\.global|\.island)*$/
/**
 * Scan the components inside different components folders
 * and return a unique list of components
 * @param dirs all folders where components are defined
 * @param srcDir src path of your app
 * @param report records the problems found while scanning
 * @returns {Promise} Component found promise
 */
export async function scanComponents (dirs: ComponentsDir[], srcDir: string, report: ScanReporter = reportScanProblem): Promise<Component[]> {
  // All scanned components
  const components: Component[] = []

  // Index into `components` by pascal name to avoid a linear scan per file
  const componentsByName = new Map<string, Array<{ component: Component, index: number }>>()

  // Keep resolved path to avoid duplicates
  const filePaths = new Set<string>()

  // All scanned paths
  const scannedPaths: string[] = []

  const dirFilesList = await Promise.all(dirs.map(dir =>
    existsSync(dir.path)
      ? glob(dir.pattern!, { cwd: dir.path, ignore: dir.ignore }).then(files => files.sort())
      : Promise.resolve([] as string[]),
  ))
  const siblingsCache = new Map<string, Promise<Set<string>>>()
  const getSiblings = (parentDir: string) => {
    let cached = siblingsCache.get(parentDir)
    if (!cached) {
      cached = readdir(parentDir).then(entries => new Set(entries), () => new Set<string>())
      siblingsCache.set(parentDir, cached)
    }
    return cached
  }

  for (let i = 0; i < dirs.length; i++) {
    const dir = dirs[i]!
    // A map from resolved path to component name (used for making duplicate warning message)
    const resolvedNames = new Map<string, string>()

    const files = dirFilesList[i]!

    // Check if the directory exists (globby will otherwise read it case insensitively on MacOS)
    if (files.length) {
      const siblings = await getSiblings(dirname(dir.path))
      const directory = basename(dir.path)
      if (!siblings.has(directory)) {
        const directoryLowerCase = directory.toLowerCase()
        for (const sibling of siblings) {
          if (sibling.toLowerCase() === directoryLowerCase) {
            const nuxt = useNuxt()
            const original = resolveToAlias(dir.path, nuxt)
            const corrected = resolveToAlias(join(dirname(dir.path), sibling), nuxt)
            report(`NUXT_B3008\0${dir.path}\0${sibling}`, [], () => componentDiagnostics.NUXT_B3008({ scannedPath: corrected, expectedPath: original }))
            break
          }
        }
      }
    }

    for (const _file of files) {
      const filePath = join(dir.path, _file)

      if (scannedPaths.some(d => filePath.startsWith(d)) || isIgnored(filePath)) {
        continue
      }

      // Avoid duplicate paths
      if (filePaths.has(filePath)) { continue }

      filePaths.add(filePath)

      /**
       * Create an array of prefixes base on the prefix config
       * Empty prefix will be an empty array
       * @example prefix: 'nuxt' -> ['nuxt']
       * @example prefix: 'nuxt-test' -> ['nuxt', 'test']
       */
      const prefixParts = ([] as string[]).concat(
        dir.prefix ? splitByCase(dir.prefix) : [],
        (dir.pathPrefix !== false) ? splitByCase(relative(dir.path, dirname(filePath))) : [],
      )

      /**
       * In case we have index as filename the component become the parent path
       * @example third-components/index.vue -> third-component
       * if not take the filename
       * @example third-components/Awesome.vue -> Awesome
       */
      let fileName = basename(filePath, extname(filePath))

      const island = ISLAND_RE.test(fileName) || dir.island
      const global = GLOBAL_RE.test(fileName) || dir.global
      const mode = island ? 'server' : (fileName.match(COMPONENT_MODE_RE)?.[1] || 'all') as 'client' | 'server' | 'all'
      fileName = fileName.replace(MODE_REPLACEMENT_RE, '')

      if (fileName.toLowerCase() === 'index') {
        fileName = dir.pathPrefix === false ? basename(dirname(filePath)) : '' /* inherits from path */
      }

      const suffix = (mode !== 'all' ? `-${mode}` : '')
      const componentNameSegments = resolveComponentNameSegments(fileName.replace(QUOTE_RE, ''), prefixParts)
      const pascalName = pascalCase(componentNameSegments)

      if (LAZY_COMPONENT_NAME_REGEX.test(pascalName)) {
        report(`NUXT_B3009\0${filePath}`, [filePath], () => componentDiagnostics.NUXT_B3009({ component: pascalName, filePath: linkToAlias(filePath) }))
      }

      if (resolvedNames.has(pascalName + suffix) || resolvedNames.has(pascalName)) {
        warnAboutDuplicateComponent(report, pascalName, filePath, resolvedNames.get(pascalName) || resolvedNames.get(pascalName + suffix)!)
        continue
      }
      resolvedNames.set(pascalName + suffix, filePath)

      const kebabName = kebabCase(componentNameSegments)
      const shortPath = relative(srcDir, filePath)
      const chunkName = 'components/' + kebabName + suffix

      let component: Component = {
        // inheritable from directory configuration
        mode,
        global,
        island,
        prefetch: Boolean(dir.prefetch),
        preload: Boolean(dir.preload),
        // specific to the file
        filePath,
        declarationPath: filePath,
        pascalName,
        kebabName,
        chunkName,
        shortPath,
        export: 'default',
        // by default, give priority to scanned components
        priority: dir.priority ?? 1,
        // @ts-expect-error untyped property
        _scanned: true,
      }

      if (typeof dir.extendComponent === 'function') {
        component = (await dir.extendComponent(component)) || component
      }

      // Ignore files like `~/components/index.vue` which end up not having a name at all
      if (!pascalName) {
        report(`NUXT_B3010\0${filePath}`, [filePath], () => componentDiagnostics.NUXT_B3010({ filePath: linkToAlias(filePath) }))
        continue
      }

      const existingEntries = componentsByName.get(component.pascalName)
      const existingEntry = existingEntries?.find(e => e.component.mode === 'all' || e.component.mode === component.mode)
      // Ignore component if component is already defined (with same mode)
      if (existingEntry) {
        const existingComponent = existingEntry.component
        const existingPriority = existingComponent.priority ?? 0
        const newPriority = component.priority ?? 0

        // Replace component if priority is higher
        if (newPriority > existingPriority) {
          components[existingEntry.index] = component
          existingEntry.component = component
        }
        // Warn if a user-defined (or prioritized) component conflicts with a previously scanned component
        if (newPriority > 0 && newPriority === existingPriority) {
          warnAboutDuplicateComponent(report, pascalName, filePath, existingComponent.filePath)
        }

        continue
      }

      const entry = { component, index: components.length }
      if (existingEntries) {
        existingEntries.push(entry)
      } else {
        componentsByName.set(component.pascalName, [entry])
      }
      components.push(component)
    }
    scannedPaths.push(withTrailingSlash(dir.path))
  }

  return components
}

function warnAboutDuplicateComponent (report: ScanReporter, componentName: string, filePath: string, duplicatePath: string) {
  report(`NUXT_B3011\0${componentName}\0${filePath}\0${duplicatePath}`, [filePath, duplicatePath], () => componentDiagnostics.NUXT_B3011({ component: componentName, filePath: linkToAlias(filePath), duplicatePath: linkToAlias(duplicatePath) }))
}

const LAZY_COMPONENT_NAME_REGEX = /^Lazy(?=[A-Z])/
