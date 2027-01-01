import { stat } from 'node:fs/promises'
import { isAbsolute } from 'pathe'
import type { Plugin } from 'rollup'
import type { Nitro } from 'nitropack/types'
import { isInsideNodeModules } from '@nuxt/kit/internal'

const getVersion = (file: string) => stat(file).then(stats => `${stats.mtimeMs}:${stats.size}`, () => undefined)

/**
 * Reload Nitro when a file changes during the first build of its rollup watcher. A new watcher is
 * created on each `rollup:reload`.
 *
 * TODO: remove when rollup detects changes made during the first build of `watch()`. It only watches
 * the files of a build once that build has loaded all of them, so a change made to one of them
 * before then never causes another build.
 */
export function reloadOnFirstBuildChanges (nitro: Pick<Nitro, 'hooks'>): Plugin {
  const versions = new Map<string, Promise<string | undefined>>()
  let isFirstBuild = true

  const reloadIfChanged = async () => {
    if (!isFirstBuild) { return }
    isFirstBuild = false
    const loaded = [...versions]
    versions.clear()
    const changed = await Promise.all(loaded.map(async ([file, version]) => await version !== await getVersion(file)))
    if (changed.includes(true)) {
      await nitro.hooks.callHook('rollup:reload')
    }
  }
  // not awaited, as the dev server handles these hooks next and a later build can end in the meantime
  nitro.hooks.hook('dev:reload', () => { void reloadIfChanged() })
  nitro.hooks.hook('dev:error', () => { void reloadIfChanged() })

  return {
    name: 'nuxt:nitro-first-build-changes',
    load: {
      order: 'pre',
      async handler (id) {
        if (!isFirstBuild || !isAbsolute(id) || isInsideNodeModules(id) || versions.has(id)) { return }
        const version = getVersion(id)
        versions.set(id, version)
        await version
      },
    },
    closeWatcher () {
      versions.clear()
      isFirstBuild = true
    },
  }
}
