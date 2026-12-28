import { compileTemplate } from '@vue/compiler-sfc'
import { describe, expect, it, vi } from 'vitest'
import { createSsrLoadClientTransform } from '../src/islands-v2/plugins/compiler/ssr-load-client'
import { ssrSlotFallbackTransform } from '../src/islands-v2/plugins/compiler/ssr-slot-fallback'
import { type ScannedImport, scanSfcSource } from '../src/islands-v2/plugins/scan'

const FILE = '/app/components/Island.server.vue'
const COUNTER: ScannedImport = { path: '/app/components/Counter.vue', export: 'default' }

describe('islands v2 `nuxt-client` alias', () => {
  it.each([
    ['<Counter nuxt-client :multiplier="2" />', '<Counter v-load-client :multiplier="2" />'],
    ['<Counter :nuxt-client="enabled" />', '<Counter v-load-client="!!(enabled)" />'],
    ['<Counter v-bind:nuxt-client="enabled" />', '<Counter v-load-client="!!(enabled)" />'],
    ['<Counter nuxt-client="" />', '<Counter v-load-client />'],
    ['<Counter nuxt-client="false" />', '<Counter v-load-client="!!(false)" />'],
    ['<Counter nuxt-client="someFlag" />', '<Counter v-load-client="!!(someFlag)" />'],
    ['<Counter nuxt-client="a" :nuxt-client="b" />', '<Counter v-load-client="!!(b)" />'],
    ['<Counter nuxt-client v-load-client="enabled" />', '<Counter v-load-client="enabled" />'],
    ['<Wrapper><Counter nuxt-client /></Wrapper>', '<Wrapper><Counter v-load-client /></Wrapper>'],
    ['<Wrapper><Counter :nuxt-client="enabled" /></Wrapper>', '<Wrapper><Counter v-load-client="!!(enabled)" /></Wrapper>'],
    ['<Wrapper><Counter nuxt-client="false" /></Wrapper>', '<Wrapper><Counter v-load-client="!!(false)" /></Wrapper>'],
    ['<Wrapper v-slot="{ on }"><Counter nuxt-client="on && someFlag" /></Wrapper>', '<Wrapper v-slot="{ on }"><Counter v-load-client="!!(on && someFlag)" /></Wrapper>'],
  ])('compiles `%s` like `%s`', (alias, directive) => {
    for (const ssr of [true, false]) {
      const code = compile(alias, ssr)
      expect(code).toBe(compile(directive, ssr))
      expect(code).not.toContain('nuxt-client')
      expect(code).not.toContain('nuxtClient')
      expect(code.includes('chunk: "counter"')).toBe(ssr)
    }
    if (alias.startsWith('<Wrapper>')) { expect(compile(alias, true)).toContain('_createVNode(_islandClientBoundary') }
  })

  it('prefixes a static value like a directive expression', () => {
    expect(compile('<Counter nuxt-client="someFlag" />', true)).toContain('enabled: !!(_ctx.someFlag)')
  })

  it('leaves the attribute on a plain element', () => {
    expect(compile('<div nuxt-client />', true)).toContain('nuxt-client')
  })

  it('forwards _scopeId into _islandRenderClient when rewriting ssrRenderVNode inside a slot', () => {
    const transform = createSsrLoadClientTransform(() => ({ chunk: 'counter', exportName: 'default' }))
    const { code } = compileTemplate({
      id: 'data-v-test',
      filename: FILE,
      source: '<Wrapper><component :is="Counter" v-load-client /></Wrapper>',
      ssr: true,
      scoped: true,
      slotted: true,
      ssrCssVars: [],
      compilerOptions: {
        scopeId: 'data-v-test',
        nodeTransforms: [transform, ssrSlotFallbackTransform],
      },
    })
    expect(code).toContain('_push(_islandRenderClient(_resolveDynamicComponent(_ctx.Counter), null, null, _parent, {')
    expect(code).toContain('}, _scopeId))')
    expect(code).not.toMatch(/_push\(_islandRenderClient\([\s\S]*?\), _scopeId\)/)
  })

  it.each([
    ['<slot>fallback</slot>', '_ssrRenderSlot('],
    ['<Transition><slot>fallback</slot></Transition>', '_ssrRenderSlotInner('],
  ])('gives the fallback of `%s` a push parameter', (template, helper) => {
    const code = compile(template, true)
    expect(code).toContain(`${helper}_ctx.$slots, "default", {}, (_push) => {`)
  })

  it('scans the alias like the directive and warns once per file', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const alias = await scan('<Counter nuxt-client /><Counter :nuxt-client="enabled" /><div nuxt-client />')
    const directive = await scan('<Counter v-load-client />')
    warn.mockRestore()

    expect(alias.targets).toEqual(directive.targets)
    expect(alias.targets).toEqual([['Counter', COUNTER]])
    expect(alias.warnings).toEqual([expect.stringMatching(/`nuxt-client`.*deprecated/)])
    expect(directive.warnings).toEqual([])
  })

  it('suggests a condition that keeps falsy values static', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fixes } = await scan('<Counter :nuxt-client="enabled" />')
    warn.mockRestore()

    expect(fixes).toEqual([expect.stringContaining('`v-load-client="!!(condition)"`')])
  })
})

function compile (template: string, ssr: boolean): string {
  const transform = createSsrLoadClientTransform(() => ({ chunk: 'counter', exportName: 'default' }))
  return compileTemplate({
    id: 'test',
    filename: FILE,
    source: `<div>${template}</div>`,
    ssr,
    ssrCssVars: [],
    compilerOptions: { nodeTransforms: [transform, ssrSlotFallbackTransform] },
  }).code
}

async function scan (template: string) {
  const targets: Array<[string, ScannedImport]> = []
  const warnings: string[] = []
  const fixes: Array<string | undefined> = []
  const warned = new Set<string>()
  await scanSfcSource(`<template><div>${template}</div></template>`, FILE, {
    root: '/app',
    additionalImports: new Map([['Counter', COUNTER]]),
    serverOnlyFiles: new Set(),
    registerTarget: (_file, tag, target) => { targets.push([tag, target]) },
    warn (key, report) {
      if (warned.has(key)) { return }
      warned.add(key)
      const diagnostic: Error & { fix?: string } = report()
      warnings.push(diagnostic.message)
      fixes.push(diagnostic.fix)
    },
  })
  return { targets, warnings, fixes }
}
