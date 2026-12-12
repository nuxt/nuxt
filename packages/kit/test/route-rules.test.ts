import fc from 'fast-check'
import { defu } from 'defu'
import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { addRoute, compareRoutes, createRouter, findAllRoutes } from 'rou3'
import { runWithNuxtContext } from '../src/context.ts'
import { decodeRoutePath, foldRouteCase, foldRouteRulePath, matchAllRouteRules, mergeAllRouteRules } from '../src/internal/route-path.ts'
import { assertCaseIndependentRouteRuleKey, assertEncodingIndependentRouteRuleKey, assertSupportedRouteRuleKey, createNormalizedRouteRulesRouter, findCaseDependentConstraint, findCaseDependentRouteRuleKeyPart, findEncodingDependentConstraint, foldRouteRulePattern, normalizeRouteRuleKey, normalizeRouteRuleLookupPath, normalizeRouteRulePath, resolveRouteRulesRoutes, toPayloadPageRouteRuleKey, toPayloadRouteRuleEntries, toPayloadRouteRuleKeys } from '../src/internal/route-rules.ts'

const RESERVED_RE = /[%;/?:@&=+$,#]/g

const pathSegment = fc.oneof(
  fc.string(),
  fc.string({ unit: 'grapheme' }),
  fc.constantFrom('a', 'A', 'Ünicode', '测试', 'cafÉ', '100% legit', '%', '%2F', '%25', '%2525', '%C3', '+', ' ', 'a?b', 'a#b'),
)
const routePath = fc.array(pathSegment, { minLength: 1, maxLength: 3 }).map(segments => '/' + segments.join('/'))

describe('decodeRoutePath', () => {
  it('decodes percent-encoded paths', () => {
    expect(decodeRoutePath('/pre/t%65st')).toBe('/pre/test')
    expect(decodeRoutePath('/%E6%B5%8B%E8%AF%95')).toBe('/测试')
  })

  it('decodes double-encoded sequences only once', () => {
    expect(decodeRoutePath('/pre/%2574est')).toBe('/pre/%74est')
  })

  it('leaves reserved characters encoded', () => {
    expect(decodeRoutePath('/pre%2Ftest')).toBe('/pre%2Ftest')
    expect(decodeRoutePath('/pre%3Ftest')).toBe('/pre%3Ftest')
  })

  it('returns unchanged paths that are not percent-encoded or cannot be decoded', () => {
    expect(decodeRoutePath('/pre/test')).toBe('/pre/test')
    expect(decodeRoutePath('/100% legit')).toBe('/100% legit')
    expect(decodeRoutePath('/caf%C3')).toBe('/caf%C3')
  })

  it('decodes only the path portion of a query-bearing path', () => {
    expect(decodeRoutePath('/pre/t%65st?next=%252Fhome')).toBe('/pre/test?next=%252Fhome')
    expect(decodeRoutePath('/pre/test?next=%41')).toBe('/pre/test?next=%41')
  })

  it('should never change the number of path segments', () => {
    fc.assert(fc.property(routePath, (path) => {
      expect(decodeRoutePath(path).split('/').length).toBe(path.split('/').length)
    }), { numRuns: 1000 })
  })

  it('should never introduce a query delimiter', () => {
    fc.assert(fc.property(routePath, (path) => {
      fc.pre(!path.includes('?'))
      expect(decodeRoutePath(path)).not.toContain('?')
    }), { numRuns: 1000 })
  })

  it('should leave every reserved character encoded', () => {
    fc.assert(fc.property(fc.constantFrom(...';/?:@&=+$,#'), (char) => {
      const path = '/x' + encodeURIComponent(char) + 'y'
      expect(decodeRoutePath(path)).toBe(path)
    }))
  })
})

describe('matchAllRouteRules', () => {
  const router = createNormalizedRouteRulesRouter([
    { route: '/**', data: { all: true } },
    { route: '/docs/**', data: { docs: true, layout: 'docs' } },
    { route: '/docs/*', data: { page: true } },
    { route: '/docs/internal/**', data: { internal: true, layout: 'internal' } },
  ], '', true)
  const match = (path: string) => router.matchAllRanked('', normalizeRouteRuleLookupPath(path, true))
  const rules = (path: string) => matchAllRouteRules(match, path).map(r => r.data)

  it('should match the path and the path with encoded slashes as separators, without duplicates', () => {
    expect(rules('/Docs/Internal%2FX')).toEqual([{ all: true }, { docs: true, layout: 'docs' }, { page: true }, { internal: true, layout: 'internal' }])
    expect(matchAllRouteRules(match, '/docs/internal/x')).toEqual(match('/docs/internal/x'))
    expect(matchAllRouteRules(match, '/docs/internal%252Fx')).toEqual(match('/docs/internal%252Fx'))
    expect(matchAllRouteRules(match, '/docs/a?next=%2Fdocs%2Finternal')).toEqual(match('/docs/a'))
  })

  it('should match the path with each run of slashes collapsed', () => {
    for (const path of ['//docs/internal/x', '///docs/internal/x', '/docs//internal/x', '/%2Fdocs/internal/x', '/%2fdocs%2F%2Finternal/x']) {
      expect(rules(path), path).toEqual([{ all: true }, { docs: true, layout: 'docs' }, { page: true }, { internal: true, layout: 'internal' }])
    }
    expect(matchAllRouteRules(match, '/docs/a?next=//docs/internal')).toEqual(match('/docs/a'))

    const slug = createNormalizedRouteRulesRouter([{ route: '/docs/:slug', data: { slug: true } }], '', true)
    expect(matchAllRouteRules(path => slug.matchAllRanked('', normalizeRouteRuleLookupPath(path, true)), '//docs/a%2Fb').map(r => r.data)).toEqual([{ slug: true }])
  })

  it('orders the rules matched through each reading by the rank of their pattern', () => {
    const ranked = createNormalizedRouteRulesRouter([
      { route: '/a/**', data: { layout: 'a' } },
      { route: '/:p/b', data: { layout: 'p' } },
    ], '', true)
    const match = (path: string) => matchAllRouteRules(path => ranked.matchAllRanked('', normalizeRouteRuleLookupPath(path, true)), path).map(r => r.data)
    for (const path of ['/a/b', '/a//b', '/a%2Fb']) {
      expect(match(path), path).toEqual([{ layout: 'p' }, { layout: 'a' }])
    }
  })
})

describe('mergeAllRouteRules', () => {
  function createMerge (routeRules: Record<string, Record<string, any>>) {
    const router = createNormalizedRouteRulesRouter(Object.entries(routeRules).map(([route, data]) => ({ route, data })), '', true)
    const merged: unknown[][] = []
    const merge = (path: string) => mergeAllRouteRules(path => router.matchAllRanked('', normalizeRouteRuleLookupPath(path, true)), path, (rules) => {
      merged.push(rules.map(r => r.data))
      return defu({}, ...rules.map(r => r.data).reverse()) as Record<string, any>
    })
    return { merge, merged }
  }

  it('keeps a middleware the rules of any one reading of the path enable', () => {
    const routeRules = {
      '/en/:page': { appMiddleware: { auth: false } },
      '/:locale/admin/**': { appMiddleware: { auth: true } },
    }
    const { merge } = createMerge(routeRules)
    for (const path of ['/en/admin%2Fusers', '/en/admin%2fusers', '/en/admin/users', '/en//admin/users']) {
      expect(merge(path).appMiddleware, path).toEqual({ auth: true })
    }
    expect(merge('/en/admin').appMiddleware).toEqual({ auth: false })
    expect(routeRules).toEqual({ '/en/:page': { appMiddleware: { auth: false } }, '/:locale/admin/**': { appMiddleware: { auth: true } } })
  })

  it('keeps a middleware disabled when the rules of every reading disable it', () => {
    const { merge } = createMerge({
      '/admin/**': { appMiddleware: { auth: true, log: true } },
      '/admin/login': { appMiddleware: { auth: false } },
    })
    for (const path of ['/admin/login', '/admin%2Flogin', '//admin/login']) {
      expect(merge(path).appMiddleware, path).toEqual({ auth: false, log: true })
    }
    for (const path of ['/admin/users', '/admin//login']) {
      expect(merge(path).appMiddleware, path).toEqual({ auth: true, log: true })
    }
  })

  it('merges the rules of a path with a single reading once', () => {
    const { merge, merged } = createMerge({
      '/**': { appMiddleware: { auth: true } },
      '/:page': { appMiddleware: { auth: false } },
    })
    expect(merge('/login')).toEqual({ appMiddleware: { auth: false } })
    expect(merged).toEqual([[{ appMiddleware: { auth: true } }, { appMiddleware: { auth: false } }]])
  })

  it('merges every other rule in rank order across the readings', () => {
    const { merge } = createMerge({
      '/en/:page': { appLayout: 'page', appMiddleware: { auth: false, log: true } },
      '/:locale/admin/**': { appLayout: 'admin', ssr: false, appMiddleware: { auth: true, log: false } },
    })
    expect(merge('/en/admin%2Fusers')).toEqual({ appLayout: 'page', ssr: false, appMiddleware: { auth: true, log: true } })
  })
})

describe('normalizeRouteRulePath', () => {
  it('should fold by case-folding the unfolded key', () => {
    fc.assert(fc.property(routePath, (path) => {
      expect(normalizeRouteRulePath(path, true)).toBe(foldRouteCase(normalizeRouteRulePath(path, false)))
    }), { numRuns: 1000 })
  })

  it('should normalize an encoded request path onto its decoded rule key', () => {
    const unreservedSegment = pathSegment.map(segment => segment.replace(RESERVED_RE, ''))
    fc.assert(fc.property(fc.array(unreservedSegment, { minLength: 1, maxLength: 3 }), fc.boolean(), (segments, fold) => {
      const decoded = '/' + segments.join('/')
      const encoded = '/' + segments.map(segment => encodeURIComponent(segment)).join('/')
      expect(normalizeRouteRulePath(encoded, fold)).toBe(normalizeRouteRulePath(decoded, fold))
    }), { numRuns: 1000 })
  })
})

describe('foldRouteCase', () => {
  const equalIgnoringCase = (a: string, b: string) => new RegExp(`^\\u${a.charCodeAt(0).toString(16).padStart(4, '0')}$`, 'i').test(b)

  it('should fold two code units together exactly when a case-insensitive regex treats them as equal', () => {
    for (let code = 0; code <= 0xFFFF; code++) {
      const char = String.fromCharCode(code)
      const folded = foldRouteCase(char)
      expect(folded.length, char).toBe(1)
      expect(equalIgnoringCase(char, folded), char).toBe(true)
      for (const other of [char.toUpperCase(), char.toLowerCase()]) {
        if (other.length !== 1) { continue }
        expect(foldRouteCase(other) === folded, `${char} / ${other}`).toBe(equalIgnoringCase(char, other))
      }
    }
  })

  it('should fold two characters together exactly when a case-insensitive vue-router route matches one with the other', () => {
    const chars = [...'aAzZéÉßſİiKkςσΣµμΜϐβᲂоОᲃсС𐐀𐐨']
    for (const a of chars) {
      for (const b of chars) {
        expect(foldRouteCase(a) === foldRouteCase(b), `${a} ${b}`).toBe(new RegExp(`^${a}$`, 'i').test(b))
      }
    }
  })

  it('should fold letters the way vue-router compares them', () => {
    expect(foldRouteCase('/ΣΊΓΜΑ/ςίγμα')).toBe('/σίγμα/σίγμα')
    expect(foldRouteCase('/µ/ᲂкно/ABC')).toBe('/μ/окно/abc')
    expect(foldRouteCase('/İ/\u212A/ẞ/ß/\u{10400}')).toBe('/İ/\u212A/ẞ/ß/\u{10400}')
  })
})

describe('foldRouteRulePath', () => {
  it('should fold plain and percent-encoded characters', () => {
    expect(foldRouteRulePath('/Admin/%C3%89cole')).toBe('/admin/%C3%A9cole')
    expect(foldRouteRulePath('/%41dmin')).toBe('/admin')
    expect(foldRouteRulePath(encodeURI('/ΣΊΓΜΑ/ςίγμα'))).toBe(encodeURI('/σίγμα/σίγμα'))
  })

  it('should leave escapes without a folded form as written', () => {
    expect(foldRouteRulePath('/a%2Fb/%e6%b5%8b')).toBe('/a%2Fb/%e6%b5%8b')
    expect(foldRouteRulePath('/%zz/%C3')).toBe('/%zz/%C3')
  })
})

describe('foldRouteRulePattern', () => {
  it('should keep param names and backslash escapes', () => {
    expect(foldRouteRulePattern('GET /Users/:userId/**:Rest')).toBe('get /users/:userId/**:Rest')
    expect(foldRouteRulePattern('/N/:id(\\D+)')).toBe('/n/:id(\\D+)')
  })

  it('should keep constraints as written', () => {
    expect(foldRouteRulePattern('/X/:id((?:foo|bar))/:Rest')).toBe('/x/:id((?:foo|bar))/:Rest')
    expect(foldRouteRulePattern('/X/:id([A-z]+)')).toBe('/x/:id([A-z]+)')
    expect(foldRouteRulePattern('/X/:id([A-Z]+)')).toBe('/x/:id([A-Z]+)')
  })
})

describe('normalizeRouteRuleKey', () => {
  it('should fold literal text but not regex constraints', () => {
    expect(normalizeRouteRuleKey('/X/:id(\\D+)', true)).toBe('/x/:id(\\D+)')
    expect(normalizeRouteRuleKey('/X/:id(\\W|\\S|\\B)/Y', true)).toBe('/x/:id(\\W|\\S|\\B)/y')
    expect(normalizeRouteRuleKey('/X/:id([A-z]+)', true)).toBe('/x/:id([A-z]+)')
    expect(normalizeRouteRuleKey('/:a(\\P{Lu}+)-:b([A-Z](?:\\D))', true)).toBe('/:a(\\P{Lu}+)-:b([A-Z](?:\\D))')
    expect(normalizeRouteRuleKey('/:role(Admin|User)', true)).toBe('/:role(Admin|User)')
    expect(normalizeRouteRuleKey('/X/:id([A-Z]\\D+)', false)).toBe('/X/:id([A-Z]\\D+)')
  })

  it('should treat escaped and bracketed parentheses as part of their group', () => {
    expect(normalizeRouteRuleKey('/A\\(B/:id([)]A)C', true)).toBe('/a\\(b/:id([)]A)c')
    expect(normalizeRouteRuleKey('/A/:id(\\)A)B', true)).toBe('/a/:id(\\)A)b')
    expect(normalizeRouteRuleKey('/A/:id(\\D', true)).toBe('/a/:id(\\D')
  })

  it('should decode literal text and keep regex constraints as written', () => {
    expect(normalizeRouteRuleKey('/Caf%C3%89/:id(caf%C3%A9|CAF%C3%89)', true)).toBe('/café/:id(caf%C3%A9|CAF%C3%89)')
    expect(normalizeRouteRuleKey('/Caf%C3%89/:id(caf%C3%A9|CAF%C3%89)', false)).toBe('/CafÉ/:id(caf%C3%A9|CAF%C3%89)')
    expect(normalizeRouteRuleKey('/A\\(B\\)/:x([()]+(?:A|B))/C', false)).toBe('/A\\(B\\)/:x([()]+(?:A|B))/C')
  })

  it('should match lookups against regex constraints as written', () => {
    for (const fold of [false, true]) {
      const router = createNormalizedRouteRulesRouter([
        { route: '/blog/:slug(cafe|tea)', data: { blog: true } },
        { route: '/x/:id([a-z]+)', data: { x: true } },
        { route: '/range/:id([A-Za-z_]+)', data: { range: true } },
      ], '', fold)
      const match = (path: string) => router.matchAll('', normalizeRouteRuleLookupPath(path, fold))
      expect(match('/blog/cafe'), `fold: ${fold}`).toEqual([{ blog: true }])
      expect(match('/blog/tea'), `fold: ${fold}`).toEqual([{ blog: true }])
      expect(match('/blog/caf%C3%A9'), `fold: ${fold}`).toEqual([])
      expect(match('/x/abc'), `fold: ${fold}`).toEqual([{ x: true }])
      expect(match('/x/123'), `fold: ${fold}`).toEqual([])
      expect(match('/range/ABC'), `fold: ${fold}`).toEqual([{ range: true }])
      expect(match('/range/_'), `fold: ${fold}`).toEqual([{ range: true }])
      expect(match('/range/123'), `fold: ${fold}`).toEqual([])
    }
    const folded = createNormalizedRouteRulesRouter([{ route: '/Range/:id([A-Za-z_]+)', data: { range: true } }], '', true)
    expect(folded.matchAll('', normalizeRouteRuleLookupPath('/RANGE/_', true))).toEqual([{ range: true }])
  })
})

describe('findCaseDependentRouteRuleKeyPart', () => {
  it('should find the case-dependent part in any constraint of a key', () => {
    expect(findCaseDependentRouteRuleKeyPart('/X/:id([a-z]+)/:rest((?:FOO|bar))')).toBe('F')
    expect(findCaseDependentRouteRuleKeyPart('/X/:id([A-z]+)/Y')).toBeUndefined()
  })
})

describe('assertCaseIndependentRouteRuleKey', () => {
  it('should throw on a key with a constraint that depends on letter case', () => {
    expect(() => assertCaseIndependentRouteRuleKey('/X/:id([a-z]+)/:rest((?:FOO|bar))')).toThrow('The route rule `/X/:id([a-z]+)/:rest((?:FOO|bar))` has a regex constraint that depends on letter case (`F`)')
    expect(() => assertCaseIndependentRouteRuleKey('/X/:id([A-z]+)/Y')).not.toThrow()
  })
})

describe('findEncodingDependentConstraint', () => {
  it('should accept constraints that only match characters a path keeps as they are', () => {
    for (const constraint of ['([a-z0-9-]+)', '([A-Z]+)', '(\\d{2})', '([a-z]{2,3})', '((?:foo|bar))', '(\\w+)', '([._~-]+)', '((?<name>[a-z]+))', '((?=a)[a-z]+)', '((?<!b)a)', '(^a$)', '([\\uFFFD])']) {
      expect(findEncodingDependentConstraint(constraint), constraint).toBeUndefined()
    }
  })

  it('should find the part of a constraint that depends on percent-encoding', () => {
    expect(findEncodingDependentConstraint('([é])')).toBe('[é]')
    expect(findEncodingDependentConstraint('(café)')).toBe('é')
    expect(findEncodingDependentConstraint('(caf%C3%A9)')).toBe('%')
    expect(findEncodingDependentConstraint('([%C3%A9]+)')).toBe('[%C3%A9]')
    expect(findEncodingDependentConstraint('(\\u00e9)')).toBe('\\u00e9')
    expect(findEncodingDependentConstraint('(.)')).toBe('.')
    expect(findEncodingDependentConstraint('(.{1,3})')).toBe('.')
    expect(findEncodingDependentConstraint('(\\S+)')).toBe('\\S')
    expect(findEncodingDependentConstraint('(\\D+)')).toBe('\\D')
    expect(findEncodingDependentConstraint('([^a-z]+)')).toBe('[^a-z]')
    expect(findEncodingDependentConstraint('([!-~]+)')).toBe('[!-~]')
    expect(findEncodingDependentConstraint('(a b)')).toBe(' ')
    expect(findEncodingDependentConstraint('(a{)')).toBe('{')
    expect(findEncodingDependentConstraint('(\\bfoo)')).toBe('\\b')
    expect(findEncodingDependentConstraint('([a-z]+\\B)')).toBe('\\B')
    expect(findEncodingDependentConstraint('([\\b])')).toBe('[\\b]')
  })

  it('should throw on a key with a constraint that depends on percent-encoding', () => {
    expect(() => assertEncodingIndependentRouteRuleKey('/café/:id([a-z]+)/:rest([^/])')).toThrow('The route rule `/café/:id([a-z]+)/:rest([^/])` has a regex constraint that depends on percent-encoding (`[^/]`)')
    expect(() => assertEncodingIndependentRouteRuleKey('/é:slug(\\bfoo)')).toThrow('The route rule `/é:slug(\\bfoo)` has a regex constraint that depends on percent-encoding (`\\b`)')
    expect(() => assertEncodingIndependentRouteRuleKey('/café/:id([a-z]+)')).not.toThrow()
  })
})

describe('findCaseDependentConstraint', () => {
  it('should accept constraints that match a case-folded path the way they read', () => {
    for (const constraint of ['([a-z]+)', '([A-z]+)', '([!-~]+)', '([0-9a-zA-Z_]+)', '(\\D+)', '(\\w+)', '(\\W\\S\\B\\b\\d\\s)', '((?:foo|bar))', '(café)', '(\\x61\\x31)', '([^a-zA-Z])', '(\\1)', '(.{2,3})', '((?<Name>[a-z]+))']) {
      expect(findCaseDependentConstraint(constraint), constraint).toBeUndefined()
    }
  })

  it('should find the part of a constraint that depends on letter case', () => {
    expect(findCaseDependentConstraint('(A)')).toBe('A')
    expect(findCaseDependentConstraint('([A-Z]+)')).toBe('[A-Z]')
    expect(findCaseDependentConstraint('((?:FOO))')).toBe('F')
    expect(findCaseDependentConstraint('((?:foo|BAR))')).toBe('B')
    expect(findCaseDependentConstraint('([!-a]+)')).toBe('[!-a]')
    expect(findCaseDependentConstraint('([^a-z])')).toBe('[^a-z]')
    expect(findCaseDependentConstraint('([^A-Z])')).toBe('[^A-Z]')
    expect(findCaseDependentConstraint('(\\x41+)')).toBe('\\x41')
    expect(findCaseDependentConstraint('(\\u00C9)')).toBe('\\u00C9')
    expect(findCaseDependentConstraint('(\\101)')).toBe('\\101')
    expect(findCaseDependentConstraint('(\\cA)')).toBeUndefined()
    expect(findCaseDependentConstraint('(cafÉ)')).toBe('É')
    expect(findCaseDependentConstraint('(\\p{Lu})')).toBe('L')
  })

  it('should check constraints against the case folding vue-router uses', () => {
    for (const constraint of ['([a-zçğıöşüİ]+)', '([\\u0130]+)', '(\\u212A)', '([\u{10400}]+)', '(\u{10400}+)', '([a-zσς]+)', '([^a-zA-Z]+)', '(\\W+)', '([^/]+)']) {
      expect(findCaseDependentConstraint(constraint), constraint).toBeUndefined()
    }
    expect(findCaseDependentConstraint('([a-zς]+)')).toBe('[a-zς]')
    expect(findCaseDependentConstraint('(ς)')).toBe('ς')
    expect(findCaseDependentConstraint('(µ)')).toBe('µ')
    expect(findCaseDependentConstraint('(ᲂ)')).toBe('ᲂ')
  })
})

describe('assertSupportedRouteRuleKey', () => {
  const message = (code: string, key: string) => expect.objectContaining({ name: `NUXT_${code}`, message: expect.stringContaining(`The route rule \`${key}\` in \`routeRules\``) })

  it('rejects the keys with more than one catch-all the route-rule router rejects', () => {
    const keys = [
      '/api/content/pull/*/*/blob/**',
      '/*/comments/**',
      '/a/:x+/b/**',
      '/a/:x*/:y*',
      '/api/content/pull/:repo/:number/blob/**',
      '/blog/*',
      '/blog/**',
      '/a/:x+',
      '/products/:id([a-z]+)/**',
      '/products/:id([a-z]*)',
      '/a/\\*/**',
      '/a/:x\\*/**',
    ]
    for (const key of keys) {
      let routerError: unknown
      try {
        addRoute(createRouter(), '', key, {})
      } catch (error) {
        routerError = error
      }
      if (routerError) {
        expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4027', key))
      } else {
        expect(() => assertSupportedRouteRuleKey(key, 'any'), key).not.toThrow(expect.objectContaining({ name: 'NUXT_B4027' }))
      }
    }
  })

  it('rejects a `*` before the end of a key read by Nitro v3', () => {
    for (const key of ['/*/comments', '/a/*/b', '/a/x*/b', 'GET /*/a', '/a/:p\\x*/b', '/a/\\x*/b']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4030', key))
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).not.toThrow()
    }
  })

  it('rejects a group', () => {
    for (const key of ['/book{s}?', '/users{/:id}?/posts', '/a/{b}', '/a/(\\d+)', '/a/x(\\d+)', 'GET /a/{b}']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4031', key))
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).toThrow(message('B4031', key))
    }
  })

  it('rejects an optional param that is not a last segment of its own', () => {
    for (const key of ['/a/:id?/b', '/:id?/b/', '/a/:id(\\d+)?/b', '/files/report-:id?', '/a/:id?x']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4032', key))
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).toThrow(message('B4032', key))
    }
  })

  it('rejects a catch-all before the last segment', () => {
    for (const key of ['/a/**/b', '/**/b', '/a/**:rest/b', '/a/:p+/b', '/a/:p*/b']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4033', key))
    }
    for (const key of ['/a/**/b', '/**/b', '/a/:p+/b']) {
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).toThrow(message('B4033', key))
    }
  })

  it('rejects a `*` in a last segment with other characters in a key read by Nitro v3', () => {
    for (const key of ['/a/x*', '/a/x**', '/a/**x']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4034', key))
    }
    expect(() => assertSupportedRouteRuleKey('/a/x*', 'segment')).not.toThrow()
  })

  it('rejects a `(.*)` constraint in a key read by Nitro v3', () => {
    for (const key of ['/a/:p(.*)', '/:p(.*)', 'GET /a/:p(.*)', '/a/:p(.*)/b', '/a/:p(.*)x', '/a/:p(.*)?', '/a/:p(.*)+', '/a/:p(.*)/**']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4036', key))
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).not.toThrow()
    }
    for (const key of ['/a/:p(.+)', '/a/:p(.*x)', '/a/:p(x.*)', '/a/:p(\\.*)']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).not.toThrow()
    }
  })

  it('rejects a percent-encoded reserved or pattern character', () => {
    for (const key of ['/a/%3Aid', '/a/%3aid', '/a/%7Bb%7D', '/a/%28x%29', '/a/%2A', '/a/%5Cb', '/a/%253A', '/a/%2B', '/a/%40']) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).toThrow(message('B4035', key))
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).toThrow(message('B4035', key))
    }
  })

  it('accepts the key shapes the route-rule matchers support', () => {
    const keys = [
      '/',
      '/a',
      '/a/',
      'GET /a/:id',
      '/a/:id?',
      '/a/:id?/',
      '/a/:id(\\d+)?',
      '/a/:id(\\d+)/b',
      '/a/:id([a-z]*)/b',
      '/a/:id([{}()]+)/b',
      '/a/:x.:y',
      '/a/*',
      '/*',
      '/a/**',
      '/a/**:rest',
      '/a/:p+',
      '/a/:p*',
      '/a/:p(.+)',
      '/a/\\{b\\}',
      '/a/\\(x\\)/b',
      '/a/\\:id/b',
      '/a/\\*/b',
      '/a/x\\*y/b',
      '/a/\\?/b',
      '/a/%C3%A9',
      '/a/a%20b',
      '/a/100%25',
      '/a/b%2Fc',
      '/a/b%3Fc',
    ]
    for (const key of keys) {
      expect(() => assertSupportedRouteRuleKey(key, 'any'), key).not.toThrow()
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).not.toThrow()
    }
  })

  it('reads a hyphen as part of a param name only in a key read by nitropack', () => {
    for (const key of ['/foo/:user-id(\\d+)', '/foo/:user-id?', '/foo/:user-id+', '/foo/**:user-id']) {
      expect(() => assertSupportedRouteRuleKey(key, 'segment'), key).not.toThrow()
    }
    expect(() => assertSupportedRouteRuleKey('/foo/:user-id(\\d+)', 'any')).toThrow(message('B4031', '/foo/:user-id(\\d+)'))
    expect(() => assertSupportedRouteRuleKey('/foo/:user-id?', 'any')).toThrow(message('B4032', '/foo/:user-id?'))
    expect(() => assertSupportedRouteRuleKey('/foo/:user-id+/b', 'segment')).toThrow(message('B4033', '/foo/:user-id+/b'))
  })
})

describe('toPayloadRouteRuleKeys', () => {
  it('appends the payload segment to a key for a page', () => {
    expect(toPayloadRouteRuleKeys('/', true)).toEqual(['/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:id', true)).toEqual(['/s/:id/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:id/', true)).toEqual(['/s/:id/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:id(\\d+)', true)).toEqual(['/s/:id(\\d+)/_payload.json'])
    expect(toPayloadRouteRuleKeys('GET /s', true)).toEqual(['GET /s/_payload.json'])
  })

  it('expands a trailing optional param into a payload key with the param and one without', () => {
    expect(toPayloadRouteRuleKeys('/s/:id?', true)).toEqual(['/s/:id/_payload.json', '/s/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:id?/', true)).toEqual(['/s/:id/_payload.json', '/s/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:id(\\d+)?', true)).toEqual(['/s/:id(\\d+)/_payload.json', '/s/_payload.json'])
    expect(toPayloadRouteRuleKeys('/:id?', true)).toEqual(['/:id/_payload.json', '/_payload.json'])
    expect(toPayloadRouteRuleKeys('GET /s/:id?', true)).toEqual(['GET /s/:id/_payload.json', 'GET /s/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:id?', true, 'segment')).toEqual(['/s/:id/_payload.json', '/s/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:user-id?', true, 'segment')).toEqual(['/s/:user-id/_payload.json', '/s/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:user-id+', true, 'segment')).toEqual(['/s/:user-id+'])
  })

  it('keeps catch-all keys and keys for payload URLs', () => {
    for (const key of ['/**', '/s/**', '/s/**:rest', '/s/*', '/*', '/s/:path+', '/s/:path*', '/s/_payload.json', '/s/_payload.json/', '/s/_PAYLOAD.json', '/s/_payload%2Ejson']) {
      expect(toPayloadRouteRuleKeys(key, true), key).toEqual([key])
    }
    expect(toPayloadRouteRuleKeys('/s/_PAYLOAD.json', false)).toEqual(['/s/_PAYLOAD.json/_payload.json'])
  })

  it('keeps a key for a payload URL with an escaped character, except in the nitropack syntax', () => {
    expect(toPayloadRouteRuleKeys('/s/_payload\\.json', true)).toEqual(['/s/_payload\\.json'])
    expect(toPayloadRouteRuleKeys('/s/\\_payload.json', true)).toEqual(['/s/\\_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/_payload\\.json', true, 'segment')).toEqual(['/s/_payload\\.json/_payload.json'])
  })

  it('appends the payload file name it is given', () => {
    expect(toPayloadRouteRuleKeys('/s/:id', true, 'any', '_payload.js')).toEqual(['/s/:id/_payload.js'])
    expect(toPayloadRouteRuleKeys('/s/_payload.js', true, 'any', '_payload.js')).toEqual(['/s/_payload.js'])
    expect(toPayloadRouteRuleKeys('/s/_payload.json', true, 'any', '_payload.js')).toEqual(['/s/_payload.json/_payload.js'])
  })

  it('appends the payload segment to a trailing `*` that matches one segment', () => {
    expect(toPayloadRouteRuleKeys('/s/*', true, 'segment')).toEqual(['/s/*/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/:path(.*)', true, 'segment')).toEqual(['/s/:path(.*)/_payload.json'])
    expect(toPayloadRouteRuleKeys('/s/**', true, 'segment')).toEqual(['/s/**'])
  })

  it('gives the payload keys of an optional param the rules of the page key', () => {
    const keys = ['/blog/:slug?', '/blog', '/blog/:slug', '/:p', '/**']
    const pages = createNormalizedRouteRulesRouter(keys.map(route => ({ route, data: { route } })), '', true)
    const payloads = createNormalizedRouteRulesRouter(toPayloadRouteRuleEntries(keys, true).map(([route, key]) => ({ route, data: { route: key } })), '', true)
    for (const path of ['/blog', '/blog/x']) {
      expect(payloads.matchAll('', `${path}/_payload.json`).map(data => data.route), path).toEqual(pages.matchAll('', path).map(data => data.route))
    }
  })
})

describe('toPayloadPageRouteRuleKey', () => {
  it('drops the payload segment of a key for a payload URL', () => {
    expect(toPayloadPageRouteRuleKey('/_payload.json', true)).toBe('/')
    expect(toPayloadPageRouteRuleKey('/s/:id/_payload.json', true)).toBe('/s/:id')
    expect(toPayloadPageRouteRuleKey('/s/_payload.json/', true)).toBe('/s')
    expect(toPayloadPageRouteRuleKey('/s/_PAYLOAD.json', true)).toBe('/s')
    expect(toPayloadPageRouteRuleKey('/s/_payload%2Ejson', true)).toBe('/s')
    expect(toPayloadPageRouteRuleKey('/s/_payload\\.json', true)).toBe('/s')
    expect(toPayloadPageRouteRuleKey('GET /_payload.json', true)).toBe('GET /')
    expect(toPayloadPageRouteRuleKey('GET /s/_payload.json', true)).toBe('GET /s')
    expect(toPayloadPageRouteRuleKey('/s/_payload.js', true, 'any', '_payload.js')).toBe('/s')
  })

  it('returns nothing for a key that is not for a payload URL', () => {
    for (const key of ['/', '/s/:id', '/s/**', '/s/_payload.json/x', '/s/x_payload.json']) {
      expect(toPayloadPageRouteRuleKey(key, true), key).toBeUndefined()
    }
    expect(toPayloadPageRouteRuleKey('/s/_PAYLOAD.json', false)).toBeUndefined()
    expect(toPayloadPageRouteRuleKey('/s/_payload\\.json', true, 'segment')).toBeUndefined()
    expect(toPayloadPageRouteRuleKey('/s/_payload.json', true, 'any', '_payload.js')).toBeUndefined()
  })
})

describe('toPayloadRouteRuleEntries', () => {
  it('keeps keys that fold to the same pattern in their authored order', () => {
    for (const keys of [['/account/:id', '/Account/:id/'], ['/Account/:id', '/account/:id/']]) {
      expect(toPayloadRouteRuleEntries(keys, true).map(([, key]) => key)).toEqual(keys)
    }
  })

  it('lifts the keys from the least specific to the most specific, before the keys it keeps', () => {
    expect(toPayloadRouteRuleEntries(['/a/**', '/a/:q/:n(\\d+)?', '/a/b', '/a/:q/:v?'], true)).toEqual([
      ['/a/:q/:v/_payload.json', '/a/:q/:v?'],
      ['/a/:q/_payload.json', '/a/:q/:v?'],
      ['/a/:q/:n(\\d+)/_payload.json', '/a/:q/:n(\\d+)?'],
      ['/a/:q/_payload.json', '/a/:q/:n(\\d+)?'],
      ['/a/b/_payload.json', '/a/b'],
      ['/a/**', '/a/**'],
    ])
  })
})

describe('createNormalizedRouteRulesRouter', () => {
  const routes = [
    { route: '/b/**', data: { layout: 'catch-all' } },
    { route: '/:p/a', data: { layout: 'nested' } },
    { route: '/:p/:q', data: {} },
  ]
  const compile = (code: string) => new Function(`return ${code}`)() as (method: string, path: string) => Array<{ data: Record<string, any> }>

  it('orders a pattern after the patterns that contain it', () => {
    const router = createNormalizedRouteRulesRouter(routes, '', true)
    expect(router.matchAll('', '/b/a')).toEqual([{}, { layout: 'catch-all' }, { layout: 'nested' }])
    expect(compile(router.compileToString())('', '/b/a').map(route => route.data)).toEqual([{}, { layout: 'catch-all' }, { layout: 'nested' }])
  })

  it('ranks the patterns a filter leaves out of a compiled router', () => {
    const router = createNormalizedRouteRulesRouter(routes, '', true)
    const matcher = compile(router.compileToString({ filter: data => !!data.layout }))
    expect(matcher('', '/b/a').map(route => route.data)).toEqual([{ layout: 'catch-all' }, { layout: 'nested' }])
  })

  it('orders the patterns a path matches as rou3 does, after the patterns that contain them', () => {
    const patterns = ['/**', '/**:rest', '/a/**', '/a/*', '/:p', '/a', '/a/b', '/a/:p', '/a/:p/b', '/a/:id(\\d+)', '/a/:x.:y', '/a/:id?', '/a/:p+', '/a/:p*', '/:p/b', '/:p/:q', '/a/:p/**', '/:p/**', '/a/b/**', '/a/x.json', '/a/1', '/a/b/c', '/a/:id(\\d+)?']
    const paths = ['/', '/a', '/a/b', '/a/1', '/a/x.json', '/a/b/c', '/a/b/b', '/x/b', '/a/1/b', '/a/x.y', '/a/x.y/b', '/b', '/a/b/c/b', '/a/x/b', '/a/b/x.json']
    fc.assert(fc.property(fc.uniqueArray(fc.constantFrom(...patterns), { minLength: 1 }), (keys) => {
      const routes = keys.map(route => ({ route, data: { route } }))
      const reference = createRouter<string>()
      for (const key of keys) { addRoute(reference, '', key, key) }
      const contained = (key: string) => keys.filter(other => other !== key && compareRoutes(other, key) === 'superset').length
      const router = createNormalizedRouteRulesRouter(routes, '', true)
      const matcher = compile(router.compileToString())
      for (const path of paths) {
        const expected = findAllRoutes(reference, '', path).map(route => route.data).sort((a, b) => contained(a) - contained(b))
        expect(router.matchAll('', path).map(data => data.route), path).toEqual(expected)
        expect(matcher('', path).map(route => route.data.route), path).toEqual(expected)
      }
    }), { numRuns: 500 })
  })
})

describe('resolveRouteRulesRoutes', () => {
  function host (nitro?: Record<string, unknown>): Nuxt {
    return {
      __name: 'nuxt-route-rules',
      _nitro: nitro,
      options: { app: { baseURL: '/app/' }, routeRules: { '/config': { ssr: false } } },
    } as unknown as Nuxt
  }

  it('reads the routes a Nitro v3 server has resolved', () => {
    const routes = [{ route: '/v3', method: '', data: { prerender: true } }]
    const nuxt = host({ routing: { routeRules: { routes } }, options: { baseURL: '/base/', routeRules: { '/ignored': {} } } })

    expect(runWithNuxtContext(nuxt, () => resolveRouteRulesRoutes(nuxt))).toEqual({ routes, baseURL: '/base/' })
  })

  it('reads the rules a Nitro v2 server has resolved', () => {
    const nuxt = host({ options: { baseURL: '/base/', routeRules: { '/v2': { prerender: true } } } })

    expect(runWithNuxtContext(nuxt, () => resolveRouteRulesRoutes(nuxt))).toEqual({
      routes: [{ route: '/v2', method: '', data: { prerender: true } }],
      baseURL: '/base/',
    })
  })

  it('falls back to the configured rules without a server builder', () => {
    const nuxt = host()

    expect(runWithNuxtContext(nuxt, () => resolveRouteRulesRoutes(nuxt))).toEqual({
      routes: [{ route: '/config', method: '', data: { ssr: false } }],
      baseURL: '/app/',
    })
  })
})
