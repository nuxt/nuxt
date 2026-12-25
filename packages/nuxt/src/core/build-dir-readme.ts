import { relative } from 'pathe'
import { addTemplate } from '@nuxt/kit'
import { parseNodeModulePath } from '@nuxt/kit/internal'
import type { NuxtApp } from 'nuxt/schema'

/** Describe the templates that are not written to disk, grouped by the package or project file that added them. */
async function describeVirtualFiles (app: NuxtApp, rootDir: string): Promise<string> {
  // imported when needed, as `templates.ts` cannot be evaluated before `app.ts`
  const coreTemplates = new Set(Object.values(await import('./templates.ts')).map(template => template.filename))
  const groups = new Map<string, string[]>()
  for (const { filename, write, _path } of app.templates) {
    if (write) { continue }
    const source = _path
      ? parseNodeModulePath(_path).name || relative(rootDir, _path)
      : coreTemplates.has(filename) ? 'nuxt' : 'other'
    groups.set(source, [...groups.get(source) || [], `- \`#build/${filename}\``])
  }
  if (!groups.size) {
    return ''
  }
  return `
## Virtual files

By default, the files below exist only in memory. They can be imported, but they are missing from this directory. To read their contents, either:

- set \`debug: { templates: 'write' }\` in \`nuxt.config\` and run \`nuxt prepare\` to write them here
- open the **Virtual Files** tab of [Nuxt DevTools](https://nuxt.com/modules/devtools) while \`nuxt dev\` is running

${[...groups].map(([source, files]) => `### ${source}\n\n${files.sort().join('\n')}\n`).join('\n')}`
}

/** Write a README to the build directory, for people and agents who come across it. */
export function addBuildDirReadme (): void {
  addTemplate({
    filename: 'README.md',
    write: true,
    dependsOn: [],
    getContents: async ({ nuxt, app }) => `# Nuxt build directory

Nuxt generates this directory from your project. Do not edit it or commit it: change \`nuxt.config\`, your source files or your module options instead, then run \`nuxt prepare\` to regenerate it.
${await describeVirtualFiles(app, nuxt.options.rootDir)}`,
  })
}
