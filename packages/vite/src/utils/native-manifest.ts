import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import type { NativeManifest } from '@nuxt/kit/internal'

/** A directory for the manifests of one dev server. Several can share a build directory. */
export function createManifestsDir (parent: string): string {
  return join(parent, `${process.pid}-${randomUUID()}`)
}

/** Remove the manifests of dev servers that were killed. */
export async function removeStaleManifests (parent: string): Promise<void> {
  const directories = await readdir(parent).catch(() => [])
  await Promise.all(directories.filter(name => !isRunning(Number.parseInt(name))).map(name => rm(join(parent, name), { recursive: true, force: true })))
}

function isRunning (pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The file a manifest is read from by the process that evaluates server code. */
export function getManifestPath (directory: string, id: string): string {
  return join(directory, `${id}.json`)
}

export async function writeManifest (directory: string, manifest: NativeManifest): Promise<void> {
  await mkdir(directory, { recursive: true })
  // it can contain the runtime config
  await writeFile(getManifestPath(directory, manifest.id), JSON.stringify(manifest), { mode: 0o600 })
}

export async function removeManifest (directory: string, id: string): Promise<void> {
  await rm(getManifestPath(directory, id), { force: true })
}
