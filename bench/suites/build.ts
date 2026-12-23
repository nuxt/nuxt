import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { gzipSync } from 'node:zlib'
import { quietEnv, run } from '../lib/proc.ts'
import type { Metric } from '../lib/report.ts'
import { exact, timing } from '../lib/report.ts'
import { compareHeaders, compareRow, formatBytes, formatDelta, formatMs, markdownTable } from '../lib/stats.ts'
import type { SuiteContext, SuiteResult } from '../lib/suite.ts'
import { fixtureDir, interleave } from '../lib/suite.ts'
import { clearBuildCache } from '../lib/targets.ts'

function files (dir: string, filter: (path: string) => boolean = () => true): string[] {
  const result: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name)
    if (entry.isFile() && filter(path)) {
      result.push(path)
    }
  }
  return result
}

const sum = (paths: string[], size: (path: string) => number) => paths.reduce((total, path) => total + size(path), 0)

interface OutputSizes {
  clientJs: number
  clientJsGzip: number
  clientJsFiles: number
  clientCss: number
  server: number
  serverNodeModules: number
}

function outputSizes (dir: string): OutputSizes {
  const client = files(join(dir, '.output/public/_nuxt'))
  const js = client.filter(path => path.endsWith('.js'))
  const server = files(join(dir, '.output/server'))
  const isDependency = (path: string) => path.includes('/node_modules/')
  return {
    clientJs: sum(js, path => statSync(path).size),
    clientJsGzip: sum(js, path => gzipSync(readFileSync(path)).byteLength),
    clientJsFiles: js.length,
    clientCss: sum(client.filter(path => path.endsWith('.css')), path => statSync(path).size),
    server: sum(server.filter(path => !isDependency(path)), path => statSync(path).size),
    serverNodeModules: sum(server.filter(isDependency), path => statSync(path).size),
  }
}

const sizeRows: [keyof OutputSizes, string][] = [
  ['clientJs', 'client JS'],
  ['clientJsGzip', 'client JS (gzip)'],
  ['clientJsFiles', 'client JS files'],
  ['clientCss', 'client CSS'],
  ['server', 'server output, excluding `node_modules`'],
  ['serverNodeModules', 'server `node_modules`'],
]

export async function buildSuite ({ targets, fixtures, reps, log }: SuiteContext): Promise<SuiteResult> {
  const timeRows: string[][] = []
  const outputRows: string[][] = []
  const headline: Metric[] = []
  const data: Record<string, unknown> = {}

  for (const fixture of fixtures) {
    log(`build: ${fixture.id}`)
    const build = async (target: SuiteContext['targets'][number]) => {
      const cwd = fixtureDir(target, fixture)
      const result = await run(process.execPath, [target.bin, 'build'], { cwd, env: quietEnv, timeout: 600_000 })
      return result.wall
    }
    const samples = await interleave(targets, reps, (target) => {
      clearBuildCache(fixtureDir(target, fixture))
      return build(target)
    }, 0)
    const [baseline, head] = targets.map(target => samples.get(target)!) as [number[], number[]]
    timeRows.push(compareRow(fixture.id, baseline, head))
    headline.push(timing(`\`nuxt build\` (${fixture.id})`, baseline, head, formatMs))

    log(`build: ${fixture.id} (warm)`)
    const warm = await interleave(targets, reps, (target) => {
      rmSync(join(fixtureDir(target, fixture), '.output'), { recursive: true, force: true })
      return build(target)
    })
    const [warmBaseline, warmHead] = targets.map(target => warm.get(target)!) as [number[], number[]]
    timeRows.push(compareRow(`${fixture.id} / warm`, warmBaseline, warmHead))
    headline.push(timing(`warm \`nuxt build\` (${fixture.id})`, warmBaseline, warmHead, formatMs))
    data[`${fixture.id}:warm`] = { baseline: warmBaseline, head: warmHead }

    const edit = fixture.hmr
    if (edit) {
      log(`build: ${fixture.id} (incremental)`)
      let count = 0
      const original = new Map(targets.map(target => [target, readFileSync(join(fixtureDir(target, fixture), edit.file), 'utf8')]))
      try {
        const incremental = await interleave(targets, reps, (target) => {
          writeFileSync(join(fixtureDir(target, fixture), edit.file), original.get(target)!.replace(edit.text, `${edit.text} ${++count}`))
          return build(target)
        })
        const [incrementalBaseline, incrementalHead] = targets.map(target => incremental.get(target)!) as [number[], number[]]
        timeRows.push(compareRow(`${fixture.id} / incremental`, incrementalBaseline, incrementalHead))
        headline.push(timing(`incremental \`nuxt build\` (${fixture.id})`, incrementalBaseline, incrementalHead, formatMs))
        data[`${fixture.id}:incremental`] = { baseline: incrementalBaseline, head: incrementalHead }
      } finally {
        for (const [target, contents] of original) {
          writeFileSync(join(fixtureDir(target, fixture), edit.file), contents)
        }
        // leave a build of the unedited fixture behind for the suites that read its output
        for (const target of targets) {
          await build(target)
        }
      }
    }

    const [baselineSizes, headSizes] = targets.map(target => outputSizes(fixtureDir(target, fixture))) as [OutputSizes, OutputSizes]
    for (const [key, label] of sizeRows) {
      const format = key === 'clientJsFiles' ? String : formatBytes
      outputRows.push([`${fixture.id} / ${label}`, format(baselineSizes[key]), format(headSizes[key]), formatDelta(baselineSizes[key], headSizes[key])])
    }
    headline.push(
      exact(`client JS, gzip (${fixture.id})`, baselineSizes.clientJsGzip, headSizes.clientJsGzip, formatBytes),
      exact(`server output, excluding \`node_modules\` (${fixture.id})`, baselineSizes.server, headSizes.server, formatBytes, { threshold: 0.01 }),
    )
    data[fixture.id] = { baseline: { wall: baseline, sizes: baselineSizes }, head: { wall: head, sizes: headSizes } }
  }

  const markdown = [
    `Wall time of \`nuxt build\`. Cold runs delete \`.nuxt\`, \`.output\` and \`node_modules/.cache\` first; warm runs delete only \`.output\`; incremental runs also edit the component the \`hmr\` suite edits, so caches keyed on the sources miss. Median of ${reps} interleaved runs, after one warmup for warm and incremental runs.`,
    '',
    markdownTable(['Fixture', ...compareHeaders.slice(1)], timeRows),
    '',
    'Output of the last build of each target.',
    '',
    markdownTable(['Fixture / output', 'baseline', 'head', 'delta'], outputRows),
  ].join('\n')

  return { markdown, headline, data }
}
