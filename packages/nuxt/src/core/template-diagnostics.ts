import { readFileSync } from 'node:fs'
import { normalize, relative, resolve } from 'pathe'
import { withTrailingSlash } from 'ufo'
import { hash } from 'ohash'
import type { CompilerOptions } from '@vue/compiler-core'
import type { Diagnostic } from 'nostics'
import type { ErrorReport } from 'my-bad'
import type { Component, Nuxt } from 'nuxt/schema'
import { getLayerDirectories } from '@nuxt/kit'
import { isWithinDir } from '@nuxt/kit/internal'
import { isIslandsV2 } from '../islands-v2/options.ts'
import { createFsAccessCheck, createReportFsLoader, openErrorBroadcast } from '../runtime/server/dev-error/index.ts'
import type { ErrorChannelMessage } from '../runtime/server/dev-error/index.ts'
import { createTemplateDiagnostics, readDeclaredComponentProps } from './plugins/template-diagnostics.ts'

type RouteMatcher = (path: string) => boolean

const routeMatchers = new WeakMap<Nuxt, RouteMatcher | undefined>()

/** Set the matcher static `<NuxtLink>` targets are checked against, or `undefined` to skip the check. */
export function setTemplateDiagnosticsRouteMatcher (nuxt: Nuxt, matcher: RouteMatcher | undefined): void {
  routeMatchers.set(nuxt, matcher)
}

/** Register the template diagnostics on the Vue compiler used by the Vite, webpack and rspack builders. */
export function setupTemplateDiagnostics (nuxt: Nuxt): void {
  const serverComponents = new WeakMap<Component[], Map<string, string>>()
  const declaredPropsCache = new Map<string, ReadonlySet<string> | undefined>()
  const publisher = nuxt.options.dev ? createWarningPublisher(nuxt) : undefined
  const layerDirs = nuxt.options._layers
    .map(layer => withTrailingSlash(normalize(layer.config.rootDir)))
    .filter(dir => dir === withTrailingSlash(normalize(nuxt.options.rootDir)) || !dir.includes('/node_modules/'))

  const getServerComponentMap = () => {
    const components = nuxt.apps.default?.components
    if (!components) {
      return
    }
    let tags = serverComponents.get(components)
    if (!tags) {
      tags = resolveServerComponentTags(components)
      serverComponents.set(components, tags)
    }
    return tags
  }

  const diagnostics = createTemplateDiagnostics({
    getRouteMatcher: () => routeMatchers.get(nuxt),
    getServerComponents: () => getServerComponentMap(),
    getServerComponentProps: (tag) => {
      if (!isIslandsV2(nuxt.options)) {
        return
      }
      const filePath = getServerComponentMap()?.get(tag)
      if (!filePath?.endsWith('.vue')) {
        return
      }
      if (declaredPropsCache.has(filePath)) {
        return declaredPropsCache.get(filePath)
      }
      try {
        const props = readDeclaredComponentProps(readFileSync(filePath, 'utf8'), filePath)
        declaredPropsCache.set(filePath, props)
        return props
      } catch {
        return
      }
    },
    displayPath: file => relative(nuxt.options.rootDir, file),
    filter: (file) => {
      const path = normalize(file)
      return layerDirs.some(dir => isWithinDir(path, dir) && !path.slice(dir.length).includes('node_modules/'))
    },
    onWarning: publisher?.warn,
    onWarningResolved: publisher?.clear,
  })

  if (publisher) {
    nuxt.hook('builder:watch', (event, relativePath) => {
      const fullPath = resolve(nuxt.options.srcDir, relativePath)
      declaredPropsCache.delete(fullPath)
      if (event === 'unlink' || event === 'unlinkDir') {
        diagnostics.forget(fullPath)
      }
    })
  }

  const withDiagnostics = (compilerOptions?: CompilerOptions): CompilerOptions => ({
    ...compilerOptions,
    nodeTransforms: [...compilerOptions?.nodeTransforms || [], diagnostics.nodeTransform],
  })

  nuxt.hook('build:before', () => {
    // both default to the `vue.compilerOptions` object, so each is replaced rather than mutated
    const template = (nuxt.options.vite.vue ||= {}).template ||= {}
    template.compilerOptions = withDiagnostics(template.compilerOptions)
    const loader = nuxt.options.webpack.loaders.vue
    loader.compilerOptions = withDiagnostics(loader.compilerOptions)
    const rsbuildLoader = (nuxt.options.rsbuild.vue ||= {}).vueLoaderOptions ||= {}
    rsbuildLoader.compilerOptions = withDiagnostics(rsbuildLoader.compilerOptions)
  })
}

/** Tag names of the components that only render on the server, as islands, mapped to their file path. */
function resolveServerComponentTags (components: Component[]): Map<string, string> {
  const tags = new Map<string, string>()
  for (const component of components) {
    if (component.mode !== 'server' || components.some(other => other.mode !== 'server' && other.pascalName === component.pascalName)) {
      continue
    }
    tags.set(component.pascalName, component.filePath)
    tags.set(component.kebabName, component.filePath)
    tags.set(`Lazy${component.pascalName}`, component.filePath)
    tags.set(`lazy-${component.kebabName}`, component.filePath)
  }
  return tags
}

/** Sends warnings to the dev error channel, which shows them on every open page, and retires them once fixed. */
function createWarningPublisher (nuxt: Nuxt) {
  let broadcast: ReturnType<typeof openErrorBroadcast> | undefined
  // the last report published under each id, for a channel that starts listening late
  const published = new Map<string, ErrorReport>()
  const post = (message: ErrorChannelMessage) => {
    if (message.type === 'nuxt:dev:error:warning') {
      published.set(message.report.id, message.report)
    } else if (message.type === 'nuxt:dev:error:warning:clear' && message.id) {
      published.delete(message.id)
    }
    if (!broadcast) {
      broadcast = openErrorBroadcast()
      broadcast.onmessage = (event) => {
        if ((event.data as ErrorChannelMessage | undefined)?.type === 'nuxt:dev:error:sync') {
          for (const report of published.values()) {
            broadcast!.postMessage({ type: 'nuxt:dev:error:warning', report } satisfies ErrorChannelMessage)
          }
        }
      }
    }
    broadcast.postMessage(message)
  }
  // a moved finding is raised at its new position before the old one resolves
  const raised = new Map<string, number>()
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = (task: () => unknown) => {
    queue = queue.then(task).catch(() => {})
  }
  const retire = (id: string) => enqueue(() => post({ type: 'nuxt:dev:error:warning:clear', id }))
  let canRead: Promise<(file: string) => boolean> | undefined
  const warn = (diagnostic: Diagnostic<unknown>, finding: string) => {
    const id = hash(finding)
    raised.set(id, (raised.get(id) ?? 0) + 1)
    enqueue(async () => {
      canRead ||= createFsAccessCheck({
        allow: [nuxt.options.workspaceDir, nuxt.options.rootDir, ...getLayerDirectories(nuxt).map(layer => layer.root)],
        deny: [],
      })
      const [{ createReport }, { nuxtPreset }, fs] = await Promise.all([
        import('my-bad'),
        import('my-bad/presets'),
        createReportFsLoader({ cwd: nuxt.options.rootDir, canRead: await canRead }),
      ])
      const report = await createReport(diagnostic, { cwd: nuxt.options.rootDir, kind: 'warning', loaders: [fs], presets: [nuxtPreset()] })
      post({ type: 'nuxt:dev:error:warning', report: { ...report, id } })
    })
  }
  const clear = (_diagnostic: Diagnostic<unknown>, finding: string) => {
    const id = hash(finding)
    const count = (raised.get(id) ?? 1) - 1
    if (count > 0) {
      raised.set(id, count)
      return
    }
    raised.delete(id)
    retire(id)
  }
  // the channel can outlive this instance, and a restart raises the same warnings again
  nuxt.hook('close', async () => {
    for (const id of raised.keys()) {
      retire(id)
    }
    raised.clear()
    await queue
    broadcast?.close()
  })
  return { warn, clear }
}
