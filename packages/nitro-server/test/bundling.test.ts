import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { rolldown } from 'rolldown'

const require = createRequire(import.meta.url)
const aliasH3 = require.resolve('@nuxt/nitro-server/h3')
const h3Entry = fileURLToPath(import.meta.resolve('h3'))

/** Bundle a consumer of the package subpath with `h3` left external, as the server build has it. */
async function bundleConsumer (names: string[]): Promise<string> {
  const build = await rolldown({
    input: 'virtual:consumer',
    external: [h3Entry],
    resolve: { alias: { 'h3': h3Entry, '@nuxt/nitro-server/h3': aliasH3 } },
    plugins: [{
      name: 'consumer',
      resolveId: id => id === 'virtual:consumer' ? id : undefined,
      load: id => id === 'virtual:consumer' ? `import { ${names.join(', ')} } from '@nuxt/nitro-server/h3'\nconsole.log(${names.join(', ')})\n` : undefined,
    }],
  })
  const { output } = await build.generate({ format: 'esm' })
  return output.map(chunk => 'code' in chunk ? chunk.code : '').join('\n')
}

describe('the @nuxt/nitro-server/h3 alias', () => {
  it('gives a consumer its h3 helpers as named bindings, not through one h3 namespace', async () => {
    const code = await bundleConsumer(['createError'])

    const h3Imports = code.split('\n').filter(line => line.startsWith('import ') && line.includes(h3Entry))
    expect(h3Imports).toHaveLength(1)
    expect(h3Imports[0]).toMatch(/^import \{ .*createError.* \} from /)
  })
})
