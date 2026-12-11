// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Static, h } from 'vue'
import type { VNode } from 'vue'

import { domToVNode, outerHTMLOf } from '../src/app/components/islands-v2/vnode/dom-to-vnode.ts'
import { htmlToVNode } from '../src/app/components/islands-v2/vnode/html-to-vnode.ts'
import { renderIslandSlots } from '../src/app/components/islands-v2/utils/render-slots.ts'
import { createMarkerSet, encodeMarker } from '../src/app/components/islands-v2/utils/markers.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/app/components/islands-v2/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))

const NONCE = 'abcdef0123456789abcdef01'
const MARKERS = createMarkerSet(NONCE)
const OPEN = `<!--${MARKERS.slot}${encodeMarker(['a', null, null, ''])}-->`
const CLOSE = `<!--${MARKERS.slotEnd}-->`
// A filled placeholder whose content the page rendered with a fragment start it never closes.
const STRAY_PLACEHOLDER = `${OPEN}<!--[--><!--[--><!--]-->${CLOSE}`
const COMPONENT_OPEN = `<!--${MARKERS.component}${encodeMarker([null, '/a.vue'])}-->`
const DISABLED_TELEPORT = `<!--${MARKERS.teleport}${encodeMarker(['body', true, ''])}-->`
const SIZE = 1024 * 1024
// DOM reads the walk makes on twice the input, relative to the input. A linear walk stays near 2,
// a quadratic one near 4.
const MAX_GROWTH = 3
// DOM accessors and methods counted as reads, on the prototype that defines them.
const DOM_READS = [
  'nextSibling',
  'previousSibling',
  'firstChild',
  'lastChild',
  'parentNode',
  'childNodes',
  'nodeType',
  'nodeName',
  'nodeValue',
  'localName',
  'namespaceURI',
  'attributes',
  'data',
  'isEqualNode',
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe('server scan of remote island HTML for slot placeholders', () => {
  it.each([
    ['openers without any comment end', `<!--${MARKERS.slot}[`, ''],
    ['openers each closing their comment, without a placeholder end', `<!--${MARKERS.slot}["a",null,null,""]-->`, ''],
    ['openers that share one comment end and placeholder end', `<!--${MARKERS.slot}["`, `--><!--${MARKERS.slotEnd}-->`],
  ])('stays linear on %s', (_, unit, end) => {
    const html = `${unit.repeat(SIZE / unit.length)}${end}`
    expect(scannedCharsOf(() => renderIslandSlots(html, MARKERS, {}))).toBeLessThan(4 * html.length)
  })

  it('parses no marker data for openers that share one comment end and placeholder end', () => {
    const html = `${`<!--${MARKERS.slot}[`.repeat(80_000)}--><!--${MARKERS.slotEnd}-->`
    const parse = vi.spyOn(JSON, 'parse')
    renderIslandSlots(html, MARKERS, {})
    // Only the last opener has no other opener in its comment.
    expect(parse.mock.calls.length).toBeLessThanOrEqual(1)
  })
})

describe('client walk of island DOM', () => {
  // A closed marker at the end makes the walk enter the section instead of keeping it static.
  const closed = `<!--${MARKERS.component}${encodeMarker([null, '/b.vue'])}--><!--${MARKERS.componentEnd}-->`

  it.each([
    ['client component openers without a closing comment', `<!--${MARKERS.component}${encodeMarker([null, '/a.vue'])}-->`],
    ['fragment starts without an end', '<!--[-->'],
    ['teleport anchors without an end', `<!--${MARKERS.teleport}${encodeMarker(['body', false, ''])}--><!--teleport start-->`],
  ])('stays linear on %s', (_, unit) => {
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = `<section>${unit.repeat(n)}${closed}</section>`
      return domReadsOf(() => domToVNode(container.firstChild!, { nonce: NONCE }))
    })).toBeLessThan(MAX_GROWTH)
  })

  it('stays linear on fragment-rooted islands that share one parent', () => {
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = '<!--[--><b>x</b><!--]-->'.repeat(n)
      const starts = Array.from(container.childNodes).filter(node => node.nodeType === 8 && node.nodeValue === '[')
      return domReadsOf(() => {
        for (const start of starts) { domToVNode(start, { nonce: NONCE }) }
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
  })

  describe.each(filledPlaceholders())('on %s nested in an element', (_, unit) => {
    it('stays linear when hydrating', () => {
      expect(growthOf((n) => {
        const container = document.createElement('div')
        container.innerHTML = `<div>${unit.repeat(n)}</div>`
        return domReadsOf(() => domToVNode(container.firstChild!, { nonce: NONCE }))
      }, 500)).toBeLessThan(MAX_GROWTH)
    })
  })

  // Each capture starts with no cache, so its placeholder search must not read the later islands.
  it('stays linear capturing fragment-rooted islands that share one parent and fill a placeholder', () => {
    const unit = `<!--[--><li></li>${OPEN}<!--[--><b></b><!--]-->${CLOSE}<!--]-->`
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = unit.repeat(n)
      const starts = Array.from({ length: n }, (_, i) => container.childNodes[8 * i]!)
      return domReadsOf(() => {
        for (const start of starts) { expect(outerHTMLOf(start, NONCE)).not.toBe('') }
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
  })

  // Each island has its own nonce,
  // so the later islands hold no closing comment for its placeholder.
  it('stays linear on fragment-rooted islands that share one parent and leave a filled placeholder open', () => {
    const islands = (n: number): { starts: Node[], nonces: string[] } => {
      const nonces = Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, '0'))
      const container = document.createElement('div')
      container.innerHTML = nonces.map(nonce => `<!--[--><!--${createMarkerSet(nonce).slot}${encodeMarker(['default', null, null, ''])}--><!--[-->x<!--]-->${'<!---->'.repeat(20)}<!--]-->`).join('')
      const starts = Array.from(container.childNodes).filter((_, i) => i % 26 === 0)
      return { starts, nonces }
    }
    expect(growthOf((n) => {
      const { starts, nonces } = islands(n)
      return domReadsOf(() => {
        starts.forEach((start, i) => expect(outerHTMLOf(start, nonces[i]!)).toBe(''))
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
    expect(growthOf((n) => {
      const { starts, nonces } = islands(n)
      return domReadsOf(() => {
        starts.forEach((start, i) => domToVNode(start, { nonce: nonces[i]! }))
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
  })

  describe('on a fragment-rooted island with placeholders holding a stray fragment start', () => {
    const island = (n: number): string => `<!--[-->${STRAY_PLACEHOLDER.repeat(n)}<!--]-->`

    it('stays linear when capturing the island HTML', () => {
      expect(growthOf((n) => {
        const container = document.createElement('div')
        container.innerHTML = island(n)
        return domReadsOf(() => outerHTMLOf(container.firstChild!, NONCE))
      }, 500)).toBeLessThan(MAX_GROWTH)
    })
  })

  it.each([
    ['one `v-load-client` region holding placeholders with a stray fragment start', (n: number) => `${COMPONENT_OPEN}${STRAY_PLACEHOLDER.repeat(n)}<!--${MARKERS.componentEnd}-->`],
    ['disabled teleports holding a placeholder with a stray fragment start', (n: number) => `${DISABLED_TELEPORT}<!--teleport start-->${STRAY_PLACEHOLDER}<!--teleport end-->`.repeat(n)],
    ['slot placeholder openers followed by a fragment start, without any end', (n: number) => `${OPEN}<!--[-->`.repeat(n)],
  ])('stays linear on %s', (_, content) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const slots = { a: () => [h('i')] }
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = `<section>${content(n)}</section>`
      return domReadsOf(() => domToVNode(container.firstChild!, { nonce: NONCE, slots }))
    }, 500)).toBeLessThan(MAX_GROWTH)
  })
})

describe('client refetch of island HTML with the previous tree', () => {
  it('stays linear on placeholders with fallback HTML', () => {
    const unit = `<i>x</i><!--${MARKERS.slot}${encodeMarker(['a', null, null, '<u>f</u>'])}--><!--${MARKERS.slotEnd}-->`
    expect(growthOf((n) => {
      const html = unit.repeat(n)
      const previous = htmlToVNode(html, { nonce: NONCE })
      return domReadsOf(() => htmlToVNode(html, { nonce: NONCE, previous }))
    })).toBeLessThan(MAX_GROWTH)
  })

  it('stays linear on static runs that all differ from the previous ones', () => {
    expect(growthOf((n) => {
      const previous = htmlToVNode('<i>a</i><!---->'.repeat(n), { nonce: NONCE })
      return domReadsOf(() => htmlToVNode('<i>b</i><!---->'.repeat(n), { nonce: NONCE, previous }))
    })).toBeLessThan(MAX_GROWTH)
  })

  it('reuses the same previous runs as comparing each with `isEqualNode`, in document order', () => {
    const parts = ['<i>a</i>', '<i>b</i>', 'a', '<b class="x" id="y">a</b>', '<b id="y" class="x">a</b>', '<i>a<!--c--></i>', '<p><i>a</i>b</p>', '<svg><g x="1"></g></svg>']
    const random = seededRandom(42)
    const layout = (): string => Array.from({ length: 30 }, () => {
      const run = Array.from({ length: 1 + Math.floor(random() * 3) }, () => parts[Math.floor(random() * parts.length)]).join('')
      return `${run}<!---->`
    }).join('')
    for (let round = 0; round < 15; round++) {
      const previous = htmlToVNode(layout(), { nonce: NONCE })!
      const runs = staticRunsOf(previous)
      const html = layout()
      const next = htmlToVNode(html, { nonce: NONCE, previous })!
      // Index of the previous run each new run reuses, `-1` for none.
      const reused = staticRunsOf(next).map(run => runs.findIndex(old => old.el === run.el))
      expect(reused).toEqual(expectedReuse(runs, runsOf(html)))
    }
  })
})

// Slot placeholders as the server fills them,
// with the page's slot or a stray fragment start rendered in.
function filledPlaceholders (): [string, string][] {
  return [
    ['filled slot placeholders', `${OPEN}<!--[--><!--]-->${CLOSE}`],
    ['slot placeholders holding a stray fragment start', STRAY_PLACEHOLDER],
  ]
}

// Characters `String.prototype.indexOf` scans while `fn` runs, the bulk of the server scan's work.
function scannedCharsOf (fn: () => unknown): number {
  const indexOf = String.prototype.indexOf
  let scanned = 0
  vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, search: string, from = 0) {
    const index = indexOf.call(this, search, from)
    scanned += (index === -1 ? this.length : index) - from
    return index
  })
  try {
    fn()
  } finally {
    vi.restoreAllMocks()
  }
  return scanned
}

function domReadsOf (fn: () => unknown): number {
  let reads = 0
  const owners = new Map<object, Set<string>>()
  const found = new Set<string>()
  for (const sample of [document.createElement('i'), document.createTextNode(''), document.createComment('')]) {
    for (const name of DOM_READS) {
      let owner: object | null = Object.getPrototypeOf(sample)
      while (owner && !Object.hasOwn(owner, name)) { owner = Object.getPrototypeOf(owner) }
      if (!owner) { continue }
      owners.set(owner, (owners.get(owner) ?? new Set()).add(name))
      found.add(name)
    }
  }
  const missing = DOM_READS.filter(name => !found.has(name))
  if (missing.length > 0) {
    throw new Error(`The DOM read counter found no accessor for ${missing.join(', ')} on the happy-dom node prototypes, so it would count nothing.`)
  }
  const restore: Array<() => void> = []
  for (const [owner, name] of [...owners].flatMap(([owner, names]) => [...names].map(name => [owner, name] as const))) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name)!
    if (!descriptor.get && typeof descriptor.value !== 'function') {
      throw new Error(`The DOM read counter found \`${name}\` on a happy-dom prototype as neither an accessor nor a method.`)
    }
    const wrapped: PropertyDescriptor = descriptor.get
      ? { ...descriptor, get () { reads++; return descriptor.get!.call(this) } }
      : { ...descriptor, value (this: Node, ...args: unknown[]) { reads++; return descriptor.value.apply(this, args) } }
    Object.defineProperty(owner, name, wrapped)
    restore.push(() => Object.defineProperty(owner, name, descriptor))
  }
  try {
    fn()
  } finally {
    for (const undo of restore) { undo() }
  }
  return reads
}

// Work on twice the input relative to the input, so constant factors cancel out.
function growthOf (work: (n: number) => number, n = 2000): number {
  const base = work(n)
  if (base === 0) { throw new Error('The DOM read counter counted no reads, so growth cannot be measured.') }
  return work(2 * n) / base
}

function staticRunsOf (vnode: VNode): VNode[] {
  if (vnode.type === Static) { return [vnode] }
  return Array.isArray(vnode.children) ? (vnode.children as VNode[]).flatMap(staticRunsOf) : []
}

// Top-level runs of element and text nodes of flat HTML, split at comments.
function runsOf (html: string): Node[][] {
  const template = document.createElement('template')
  template.innerHTML = html
  const runs: Node[][] = [[]]
  for (const node of template.content.childNodes) {
    if (node.nodeType === 8) { runs.push([]) } else { runs.at(-1)!.push(node) }
  }
  return runs.filter(run => run.length > 0)
}

// Index of the previous run each new run should reuse: the first unused one with equal nodes.
function expectedReuse (previous: VNode[], runs: Node[][]): number[] {
  const used = new Set<number>()
  return runs.map((nodes) => {
    const index = previous.findIndex((run, i) => {
      if (used.has(i) || (run as VNode & { staticCount: number }).staticCount !== nodes.length) { return false }
      let current = run.el as Node | null
      return nodes.every((node) => {
        const equal = !!current && node.isEqualNode(current)
        current = current?.nextSibling ?? null
        return equal
      })
    })
    used.add(index)
    return index
  })
}

function seededRandom (seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
}
