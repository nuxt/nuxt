import { existsSync } from 'node:fs'
import { cp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'pathe'
import { getLayerDirectories } from '@nuxt/kit'
import { insertStaticCsp } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { withTrailingSlash } from 'ufo'

/** Static hosts commonly map unknown paths to one of these files. */
const SPA_FALLBACK_FILES = ['index.html', '200.html', '404.html']

export async function writeStaticOutput (nuxt: Nuxt, publicDir: string, options: { ssr?: boolean } = {}): Promise<void> {
  const document = resolve(publicDir, 'index.html')

  if (!existsSync(document)) {
    throw new Error(`[nuxt:vite-server] Expected \`${document}\` to exist. Did the client build run?`)
  }

  if (nuxt.options.csp && !options.ssr) {
    for (const file of await readdir(publicDir, { recursive: true })) {
      if (!file.endsWith('.html')) { continue }
      const path = join(publicDir, file)
      await writeFile(path, insertStaticCsp(await readFile(path, 'utf-8'), nuxt), 'utf-8')
    }
  }

  const html = await readFile(document, 'utf-8')
  await rm(resolve(publicDir, 'manifest.json'), { force: true })

  // the document is a client build input, but a server build renders its own
  if (options.ssr) {
    await rm(document, { force: true })
  }

  // copied after the build, which writes into this directory and empties it first
  for (const dirs of getLayerDirectories(nuxt)) {
    if (existsSync(dirs.public)) {
      await cp(dirs.public, publicDir, { recursive: true })
    }
  }

  if (options.ssr) {
    return
  }

  for (const file of SPA_FALLBACK_FILES) {
    await writeFile(join(publicDir, file), html, 'utf-8')
  }
}

/** Drop the bundle the crawl rendered with, leaving the static site as the whole output. */
export async function finishStaticOutput (outputDir: string): Promise<void> {
  await rm(join(outputDir, 'server'), { recursive: true, force: true })
}

export function publicDirs (nuxt: Nuxt): string[] {
  return getLayerDirectories(nuxt)
    .map(dirs => withTrailingSlash(dirs.public))
    .filter(dir => existsSync(dir))
}
