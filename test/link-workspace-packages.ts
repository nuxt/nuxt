import { mkdir, symlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'

const workspaceNodeModules = fileURLToPath(new URL('../node_modules', import.meta.url))

/** Link packages installed in the workspace into an isolated temp project, as a real project has them. */
export async function linkWorkspacePackages (rootDir: string, names = ['vue', 'vue-router']) {
  await mkdir(join(rootDir, 'node_modules'), { recursive: true })
  for (const name of names) {
    await symlink(join(workspaceNodeModules, name), join(rootDir, 'node_modules', name), 'junction')
  }
}
