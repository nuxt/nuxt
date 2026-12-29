import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

interface ProbeRecord {
  pid: number
  event: 'build:reload' | 'template'
  contents?: string
}

/**
 * Add a module to the fixture copy at `fixtureURL` that records what its dev server does, so a test
 * can check the process that responds to its requests. `template` is the alias of a template to
 * record each time templates are generated. Call it before the server starts.
 */
export function probeDevServer (fixtureURL: URL, template?: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'nuxt-dev-server-probe-')), 'records')
  appendFileSync(file, '')
  mkdirSync(new URL('./modules/', fixtureURL), { recursive: true })
  writeFileSync(new URL('./modules/dev-server-probe.ts', fixtureURL), `
import { appendFileSync } from 'node:fs'

const record = data => appendFileSync(${JSON.stringify(file)}, JSON.stringify({ pid: process.pid, ...data }) + '\\n')

export default function (_options, nuxt) {
  nuxt.hook('nitro:init', nitro => nitro.hooks.hook('build:reload', () => record({ event: 'build:reload' })))
  ${template ? `nuxt.hook('app:templatesGenerated', () => record({ event: 'template', contents: nuxt.vfs[${JSON.stringify(template)}] }))` : ''}
}
`)

  const records = (event: ProbeRecord['event']) => readFileSync(file, 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as ProbeRecord)
    .filter(record => record.pid !== process.pid && record.event === event)

  return {
    /** The number of times Nitro has reloaded. */
    reloads: () => records('build:reload').length,
    /** The contents of the template after each generation. */
    templates: () => records('template').map(record => record.contents),
  }
}
