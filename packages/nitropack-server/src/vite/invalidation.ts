import { normalize } from 'pathe'
import type { EnvironmentModuleNode, ViteDevServer } from 'vite'

function useInvalidates () {
  // Store the invalidates for the next rendering
  const invalidates = new Set<string>()

  function markInvalidate (mod: EnvironmentModuleNode) {
    if (!mod.id) { return }
    if (invalidates.has(mod.id)) { return }
    invalidates.add(mod.id)
    markInvalidates(mod.importers)
  }

  function markInvalidates (mods?: EnvironmentModuleNode[] | Set<EnvironmentModuleNode>) {
    if (!mods) { return }
    for (const mod of mods) {
      markInvalidate(mod)
    }
  }

  return {
    invalidates,
    markInvalidate,
    markInvalidates,
  }
}

/**
 * Tracks the modules to re-evaluate in the Nitro dev worker. `collect` returns the module ids
 * and files changed since the previous call.
 */
export function trackInvalidates (server: ViteDevServer): { collect: () => string[] } {
  const { invalidates, markInvalidate, markInvalidates } = useInvalidates()
  const ssrModuleGraph = server.environments.ssr.moduleGraph

  // Modules invalidated by plugins (such as virtual modules invalidated in `handleHotUpdate`)
  // have no file change, so any SSR module whose invalidation or HMR timestamp advanced since
  // the previous render is collected.
  // See https://github.com/nuxt/nuxt/issues/30169.
  let lastSeenTimestamp = 0

  // Changed files are resolved against the SSR graph at render time, because the graph fills
  // lazily and a file in an extended layer is often not in it when the watcher fires.
  // The value counts down the renders a file may stay unresolved before it is dropped.
  const pendingChangedFiles = new Map<string, number>()
  const PENDING_CHANGED_FILE_RENDERS = 2

  function collectInvalidatedSsrModules () {
    for (const [file, remaining] of pendingChangedFiles) {
      const mods = ssrModuleGraph.getModulesByFile(file)
      if (!mods?.size) {
        if (remaining <= 1) {
          pendingChangedFiles.delete(file)
        } else {
          pendingChangedFiles.set(file, remaining - 1)
        }
        continue
      }

      // A `handleHotUpdate` hook reacting to this edit invalidates virtual
      // modules only in the client graph, so the SSR copy keeps serving a
      // stale evaluation. Re-evaluate any virtual module the changed file
      // imports. The SSR graph fills lazily, so the import may not exist yet
      // on the first render; stay pending until it surfaces or the countdown
      // runs out.
      // See https://github.com/nuxt/nuxt/issues/30169.
      let invalidatedVirtual = false
      const seen = new Set<EnvironmentModuleNode>()
      const invalidateVirtualImports = (mod: EnvironmentModuleNode) => {
        for (const imported of mod.importedModules) {
          if (seen.has(imported)) { continue }
          seen.add(imported)
          if (imported.id?.startsWith('\0')) {
            ssrModuleGraph.invalidateModule(imported)
            markInvalidate(imported)
            invalidatedVirtual = true
          }
          invalidateVirtualImports(imported)
        }
      }
      for (const mod of mods) {
        invalidateVirtualImports(mod)
        ssrModuleGraph.invalidateModule(mod)
      }
      markInvalidates(mods)

      if (invalidatedVirtual || remaining <= 1) {
        pendingChangedFiles.delete(file)
      } else {
        pendingChangedFiles.set(file, remaining - 1)
      }
    }

    // after the changed files, so the invalidations above are not collected again next time
    let maxSeen = lastSeenTimestamp
    for (const mod of ssrModuleGraph.idToModuleMap.values()) {
      const modTimestamp = Math.max(mod.lastHMRTimestamp, mod.lastInvalidationTimestamp)
      if (modTimestamp > lastSeenTimestamp) {
        markInvalidate(mod)
        if (modTimestamp > maxSeen) {
          maxSeen = modTimestamp
        }
      }
    }
    lastSeenTimestamp = maxSeen
  }

  server.watcher.on('all', (_event, file) => {
    invalidates.add(file)
    const normalized = normalize(file)
    markInvalidates(server.environments.client.moduleGraph.getModulesByFile(normalized))
    pendingChangedFiles.set(normalized, PENDING_CHANGED_FILE_RENDERS)
  })

  return {
    collect () {
      collectInvalidatedSsrModules()
      const ids = Array.from(invalidates)
      invalidates.clear()
      return ids
    },
  }
}
