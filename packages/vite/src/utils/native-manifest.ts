import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import type { NativeManifest } from '@nuxt/kit/internal'

const PREFIX = 'nuxt-native-runtime-'
const PID_RE = new RegExp(`^${PREFIX}(\\d+)-`)

/** Matches the manifests of every dev server, for `server.fs.deny`. */
export const MANIFESTS_GLOB = `**/${PREFIX}*/**`

/** A directory for the manifests of one dev server. It is outside the project, as they can contain private runtime config. */
export function createManifestsDir (): string {
  return join(tmpdir(), `${PREFIX}${process.pid}-${randomUUID()}`)
}

/** Remove the manifests of dev servers that were killed. */
export async function removeStaleManifests (): Promise<void> {
  const parent = tmpdir()
  const stale = (await readdir(parent)).filter((name) => {
    const pid = name.match(PID_RE)?.[1]
    return pid && !isRunning(Number(pid))
  })
  // another user can own them
  await Promise.allSettled(stale.map(name => rm(join(parent, name), { recursive: true, force: true })))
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
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = getManifestPath(directory, manifest.id)
  // it can be read while it is replaced
  const temporaryPath = `${path}.${randomUUID()}`
  await writeFile(temporaryPath, JSON.stringify(manifest), { mode: 0o600 })
  await rename(temporaryPath, path)
}

export async function removeManifest (directory: string, id: string): Promise<void> {
  await rm(getManifestPath(directory, id), { force: true })
}
