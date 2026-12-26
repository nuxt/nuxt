import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { exec } from 'tinyexec'
import { join } from 'pathe'
import { projectSuffix, runsOnceInMatrix } from './matrix'
import { buildInProcess } from './utils'

const stylesheetLinks = (html: string) => [...html.matchAll(/<link [^>]*rel="stylesheet"[^>]*>/g)]
  .filter(m => !/\sdisabled[\s>]/.test(m[0]))
  .map(m => m[0].match(/href="([^"]+)"/)![1]!)

const isEntryStylesheet = (href: string) => /\/entry\.[\w-]+\.css$/.test(href)

describe.skipIf(!runsOnceInMatrix)('inline styles', () => {
  const rootDir = fileURLToPath(new URL('./fixtures/inline-styles', import.meta.url))

  beforeAll(async () => {
    const result = await exec('pnpm', ['nuxt', 'generate', rootDir])
    if (result.exitCode !== 0) {
      throw new Error(`nuxt generate failed:\n${result.stderr}\n${result.stdout}`)
    }
  }, 120 * 1000)

  const outputDir = join(rootDir, `.output-${projectSuffix}`)

  // https://github.com/nuxt/nuxt/issues/30435
  it.each([
    ['/', 'index', '--inline-app-token:app', '--inline-page-index-token:index'],
    ['/about', 'about', '--inline-app-token:app', '--inline-page-about-token:about'],
  ])('drops duplicate stylesheet links for %s when its CSS is fully inlined', async (route, page, ...tokens) => {
    const html = await readFile(join(outputDir, 'public', route === '/' ? 'index.html' : `${page}/index.html`), 'utf-8')
    for (const token of tokens) {
      expect(html, page).toContain(token)
    }

    const cssLinks = stylesheetLinks(html)
    expect(cssLinks, page).toEqual([])
  })

  it('drops the entry stylesheet link when a global CSS source is empty', async () => {
    const html = await readFile(join(outputDir, 'public', 'index.html'), 'utf-8')
    expect(stylesheetLinks(html).filter(isEntryStylesheet)).toEqual([])
  })

  it('keeps the entry stylesheet link when a global CSS source has rules', async () => {
    const buildDir = join(rootDir, `.nuxt-global-css-${projectSuffix}`)
    const globalOutputDir = join(rootDir, `.output-global-css-${projectSuffix}`)
    await buildInProcess(rootDir, {
      css: ['~/assets/empty-global.css', '~/assets/global.css'],
      buildDir,
      nitro: { output: { dir: globalOutputDir } },
      prerender: { routes: ['/'] },
    })

    const html = await readFile(join(globalOutputDir, 'public', 'index.html'), 'utf-8')
    const [entryLink] = stylesheetLinks(html).filter(isEntryStylesheet)
    expect(entryLink).toBeDefined()

    const linked = await readFile(join(globalOutputDir, 'public', entryLink!.replace(/^\//, '')), 'utf-8')
    expect(linked).toContain('--inline-global-token:global')
  }, 120 * 1000)

  it('renders inlined stylesheets as disabled links so the client does not fetch them again', async () => {
    const html = await readFile(join(outputDir, 'public', 'about', 'index.html'), 'utf-8')
    const disabled = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)" disabled>/g)].map(m => m[1]!)
    expect(disabled.length).toBeGreaterThan(0)

    const linked = await Promise.all(disabled.map(href => readFile(join(outputDir, 'public', href.replace(/^\//, '')), 'utf-8')))
    expect(linked.join('\n')).toContain('--inline-page-about-token:about')
  })

  // https://github.com/nuxt/nuxt/issues/35715
  it('inline entry component CSS including not rendered in SSR', async () => {
    const html = await readFile(join(outputDir, 'public', 'index.html'), 'utf-8')
    expect(html).toContain('--inline-some-component-token:some-component')

    const cssLinks = stylesheetLinks(html)
    expect(cssLinks).toEqual([])
  })

  // https://github.com/nuxt/nuxt/issues/33041
  it('inlines child component styles before parent styles', async () => {
    const html = await readFile(join(outputDir, 'public', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    const childIndex = inlinedStyles.indexOf('--inline-some-component-token:some-component')
    const parentIndex = inlinedStyles.indexOf('--inline-app-token:app')
    expect(childIndex).toBeGreaterThan(-1)
    expect(parentIndex).toBeGreaterThan(childIndex)
  })

  // https://github.com/nuxt/nuxt/issues/35255
  it('drops duplicate stylesheet links for fully inlined CSS in a shared chunk', async () => {
    for (const page of ['shared-a', 'shared-b']) {
      const html = await readFile(join(outputDir, 'public', page, 'index.html'), 'utf-8')
      expect(html, page).toContain('--inline-shared-box-token:shared-box')

      const cssLinks = stylesheetLinks(html)
      expect(cssLinks, page).toEqual([])
    }
  })

  it('keeps a stylesheet link for CSS a page does not inline itself', async () => {
    const html = await readFile(join(outputDir, 'public', 'shared-css-via-js', 'index.html'), 'utf-8')
    expect(html).toContain('--inline-shared-css-via-js-token:shared-css-via-js')

    const cssLinks = stylesheetLinks(html)
    expect(cssLinks.length).toBeGreaterThan(0)

    const linked = await Promise.all(cssLinks.map(href => readFile(join(outputDir, 'public', href.replace(/^\//, '')), 'utf-8')))
    expect(linked.join('\n')).toContain('--inline-shared-with-js-module-token:shared-with-js-module')
  })

  // https://github.com/nuxt/nuxt/issues/36058
  it('keeps a stylesheet link for a component the route does not server-render', async () => {
    const html = await readFile(join(outputDir, 'public', 'client-only', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    expect(inlinedStyles).not.toContain('--inline-shared-box-token:shared-box')

    const cssLinks = stylesheetLinks(html)
    const linked = await Promise.all(cssLinks.map(href => readFile(join(outputDir, 'public', href.replace(/^\//, '')), 'utf-8')))
    expect(linked.join('\n')).toContain('--inline-shared-box-token:shared-box')
  })

  // https://github.com/nuxt/nuxt/issues/36741
  it('drops the stylesheet link for inlined CSS that an `ssr: false` page also imports', async () => {
    const html = await readFile(join(outputDir, 'public', 'spa-shared', 'index.html'), 'utf-8')
    expect(html).toContain('--inline-spa-shared-token:spa-shared')

    const cssLinks = stylesheetLinks(html)
    expect(cssLinks).toEqual([])
  })

  // https://github.com/nuxt/nuxt/issues/31558
  it('inlines static child styles before a server component and keeps lazy child styles after it', async () => {
    const html = await readFile(join(outputDir, 'public', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    const childIndex = inlinedStyles.indexOf('--island-child-token:child')
    const parentIndex = inlinedStyles.indexOf('--island-parent-token:parent')
    const lazyChildIndex = inlinedStyles.indexOf('--island-lazy-child-token:lazy-child')
    expect(childIndex).toBeGreaterThan(-1)
    expect(parentIndex).toBeGreaterThan(childIndex)
    expect(lazyChildIndex).toBeGreaterThan(parentIndex)
  })

  // https://github.com/nuxt/nuxt/issues/35188
  it('inlines CSS for a lazy component explicitly imported from #components', async () => {
    // Check the style is in the HTML
    const html = await readFile(join(outputDir, 'public', 'lazy-import/index.html'), 'utf-8')
    expect(html).toContain('--inline-lazy-import-token:lazy-import')
    // Ensure there are no linked stylesheets
    const cssLinks = stylesheetLinks(html)
    expect(cssLinks).toEqual([])
  })

  // https://github.com/nuxt/nuxt/issues/35423
  it.each([
    ['first', '--inline-first-shared-token:first-shared', '--inline-second-shared-token:second-shared'],
    ['second', '--inline-second-shared-token:second-shared', '--inline-first-shared-token:first-shared'],
  ])('inlines the correct CSS for %s when two pages share a basename', async (dir, expectedToken, otherToken) => {
    const html = await readFile(join(outputDir, 'public', dir, 'shared-name', 'index.html'), 'utf-8')
    expect(html).toContain(expectedToken)
    expect(html).not.toContain(otherToken)
    const cssLinks = stylesheetLinks(html)
    expect(cssLinks).toEqual([])
  })

  // https://github.com/nuxt/nuxt/issues/27417
  // https://github.com/nuxt/nuxt/issues/35065
  it.each([
    ['preprocessor extension imported from <script>', '--inline-preprocessor-from-script-token:preprocessor-from-script'],
    ['CSS imported as a side effect from a non-Vue JS module', '--inline-js-module-token:js-module'],
    ['CSS imported from <script setup>', '--inline-script-setup-css-token:script-setup-css'],
  ])('inlines CSS for %s', async (_, token) => {
    const html = await readFile(join(outputDir, 'public', 'js-imported-css/index.html'), 'utf-8')
    expect(html).toContain(token)
    const cssLinks = stylesheetLinks(html)
    expect(cssLinks).toEqual([])
  })
  // https://github.com/nuxt/nuxt/issues/35591
  it('inlined SSR CSS class names match rendered markup when generateScopedName is a string pattern', async () => {
    const html = await readFile(join(outputDir, 'public', 'css-modules-scoped/index.html'), 'utf-8')

    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    const rule = inlinedStyles.match(/\.([\w-]+)\s*\{[^}]*--inline-css-modules-scoped-token:\s*css-modules-scoped[^}]*\}/)
    expect(rule, 'CSS module rule was not inlined into the SSR response').toBeTruthy()

    const scopedClass = rule![1]!
    const markupClasses = new Set([...html.matchAll(/\bclass="([^"]+)"/g)].flatMap(m => m[1]!.split(/\s+/)))
    expect(markupClasses).toContain(scopedClass)
  })

  // https://github.com/nuxt/nuxt/issues/29232
  it('SSR inline styles are transformed by Vite plugins for custom style attributes', async () => {
    const html = await readFile(join(outputDir, 'public', 'custom-layout/index.html'), 'utf-8')

    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    expect(inlinedStyles).toContain('--inline-custom-layout-token:custom-layout')
    expect(inlinedStyles).toMatch(/\.xs\s*(?:\{\s*)?\.layout-container/)
  })

  it('inlines a shared CSS source for the page the `inlineStyles` predicate opts in', async () => {
    const html = await readFile(join(outputDir, 'public', 'predicate-inlined', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    expect(inlinedStyles).toContain('--inline-predicate-shared-token:predicate-shared')
  })

  it('keeps the stylesheet link for the page the `inlineStyles` predicate opts out', async () => {
    const html = await readFile(join(outputDir, 'public', 'predicate-not-inlined', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    expect(inlinedStyles).not.toContain('--inline-predicate-shared-token:predicate-shared')

    const cssLinks = stylesheetLinks(html)
    const linked = await Promise.all(cssLinks.map(href => readFile(join(outputDir, 'public', href.replace(/^\//, '')), 'utf-8')))
    expect(linked.join('\n')).toContain('--inline-predicate-shared-token:predicate-shared')
  })

  it('inlines shared child component styles before the page styles that use them', async () => {
    const html = await readFile(join(outputDir, 'public', 'shared-a', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    const childIndex = inlinedStyles.indexOf('--inline-shared-box-token:shared-box')
    const parentIndex = inlinedStyles.indexOf('--inline-shared-a-token:shared-a')
    expect(childIndex).toBeGreaterThan(-1)
    expect(parentIndex).toBeGreaterThan(childIndex)
  })

  it('renders stylesheet links child before parent when inline styles are off', async () => {
    const buildDir = join(rootDir, `.nuxt-no-inline-${projectSuffix}`)
    const noInlineOutputDir = join(rootDir, `.output-no-inline-${projectSuffix}`)
    await buildInProcess(rootDir, {
      features: { inlineStyles: false },
      buildDir,
      nitro: { output: { dir: noInlineOutputDir } },
      prerender: { routes: ['/shared-a', '/shared-diamond', '/with-layout'] },
    })

    const readLinkedCSS = async (route: string) => {
      const html = await readFile(join(noInlineOutputDir, 'public', route, 'index.html'), 'utf-8')
      const cssLinks = stylesheetLinks(html)
      const files = await Promise.all(cssLinks.map(href => readFile(join(noInlineOutputDir, 'public', href.replace(/^\//, '')), 'utf-8')))
      return files.join('\n')
    }

    const sharedA = await readLinkedCSS('shared-a')
    const childIndex = sharedA.indexOf('--inline-shared-box-token:shared-box')
    const parentIndex = sharedA.indexOf('--inline-shared-a-token:shared-a')
    expect(childIndex).toBeGreaterThan(-1)
    expect(parentIndex).toBeGreaterThan(childIndex)

    const diamond = await readLinkedCSS('shared-diamond')
    const dChild = diamond.indexOf('--inline-shared-box-token:shared-box')
    const dParentA = diamond.indexOf('--inline-shared-parent-a-token:parent-a')
    const dParentB = diamond.indexOf('--inline-shared-parent-b-token:parent-b')
    const dPage = diamond.indexOf('--inline-shared-diamond-token:diamond')
    expect(dChild).toBeGreaterThan(-1)
    expect(dParentA).toBeGreaterThan(dChild)
    expect(dParentB).toBeGreaterThan(dParentA)
    expect(dPage).toBeGreaterThan(dParentB)

    const withLayout = await readLinkedCSS('with-layout')
    const lLayout = withLayout.indexOf('--inline-layout-token:layout')
    const lChild = withLayout.indexOf('--inline-shared-box-token:shared-box')
    const lPage = withLayout.indexOf('--inline-with-layout-token:with-layout')
    expect(lLayout).toBeGreaterThan(-1)
    expect(lChild).toBeGreaterThan(-1)
    expect(lPage).toBeGreaterThan(lLayout)
    expect(lPage).toBeGreaterThan(lChild)
  }, 120 * 1000)

  it('inlines diamond shared child styles before every parent and preserves sibling order', async () => {
    const html = await readFile(join(outputDir, 'public', 'shared-diamond', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    const childIndex = inlinedStyles.indexOf('--inline-shared-box-token:shared-box')
    const parentAIndex = inlinedStyles.indexOf('--inline-shared-parent-a-token:parent-a')
    const parentBIndex = inlinedStyles.indexOf('--inline-shared-parent-b-token:parent-b')
    const pageIndex = inlinedStyles.indexOf('--inline-shared-diamond-token:diamond')
    expect(childIndex).toBeGreaterThan(-1)
    expect(parentAIndex).toBeGreaterThan(childIndex)
    expect(parentBIndex).toBeGreaterThan(parentAIndex)
    expect(pageIndex).toBeGreaterThan(parentBIndex)
  })

  it('keeps layout styles before page styles while ordering shared child styles before the page', async () => {
    const html = await readFile(join(outputDir, 'public', 'with-layout', 'index.html'), 'utf-8')
    const inlinedStyles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]!).join('\n')
    const layoutIndex = inlinedStyles.indexOf('--inline-layout-token:layout')
    const childIndex = inlinedStyles.indexOf('--inline-shared-box-token:shared-box')
    const pageIndex = inlinedStyles.indexOf('--inline-with-layout-token:with-layout')
    expect(layoutIndex).toBeGreaterThan(-1)
    expect(childIndex).toBeGreaterThan(-1)
    expect(pageIndex).toBeGreaterThan(layoutIndex)
    expect(pageIndex).toBeGreaterThan(childIndex)
  })

  it('renders component styles after stylesheet links and entry styles before them', async () => {
    const html = await readFile(join(outputDir, 'public', 'predicate-not-inlined', 'index.html'), 'utf-8')
    const linkIndex = html.search(/<link (?![^>]*\bdisabled\b)[^>]*rel="stylesheet"/)
    expect(linkIndex).toBeGreaterThan(-1)
    expect(html.indexOf('--inline-app-token:app')).toBeGreaterThan(-1)
    expect(html.indexOf('--inline-app-token:app')).toBeLessThan(linkIndex)
    expect(html.indexOf('--inline-shared-box-token:shared-box')).toBeGreaterThan(linkIndex)
  })
})
