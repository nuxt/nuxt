import type { HeadTag, SerializableHead, Unhead } from '@unhead/vue/types'
import { SafeInputPlugin } from '@unhead/vue/plugins'
import { createHead } from '@unhead/vue/server'
import { TagConfigKeys, ValidHeadTags, VueResolver, resolveTags, walkResolver } from '@unhead/vue/utils'

const SINGLE_TAGS = new Set(['htmlAttrs', 'bodyAttrs', 'base'])

/**
 * Resolve the entries of an island's head into a single serializable head input for the
 * island response, applying unhead's merging, deduplication and `useHeadSafe` rules.
 */
export function mergeIslandHead (source: Pick<Unhead<any>, 'entries' | 'plugins'>): SerializableHead {
  if (!source.entries.size) { return {} }
  const head = createHead({ disableDefaults: true, plugins: [SafeInputPlugin] })
  // registered by `useSeoMeta`
  const flatMeta = source.plugins.get('flatMeta')
  if (flatMeta) {
    head.use(flatMeta)
  }
  const islandHead: Record<string, any> = {}
  for (const entry of source.entries.values()) {
    const input = walkResolver(entry.input, VueResolver) as Record<string, unknown> | null | undefined
    if (!input) {
      continue
    }
    // the title template is applied by the head that the island response is pushed into
    const { titleTemplate, ...rest } = input
    if (!entry.options?._safe && (typeof titleTemplate === 'string' || titleTemplate === null)) {
      islandHead.titleTemplate = titleTemplate
    }
    head.push(rest, entry.options)
  }
  // read the tags before sanitization, so a `null` title still clears the page title
  head.hooks!.hook('tags:afterResolve', ({ tags }) => {
    for (const tag of tags) {
      if (tag.tag === 'title') {
        const title = toInputValue(tag)
        islandHead.title = title.textContent == null ? null : Object.keys(title).length > 1 ? title : title.textContent
      } else if (tag.tag === 'templateParams') {
        islandHead.templateParams = tag.props
      } else if (SINGLE_TAGS.has(tag.tag)) {
        islandHead[tag.tag] = toInputValue(tag)
      } else if (ValidHeadTags.has(tag.tag)) {
        (islandHead[tag.tag] ||= []).push(toInputValue(tag))
      }
    }
  })
  resolveTags(head)
  return islandHead
}

function toInputValue (tag: HeadTag): Record<string, unknown> {
  const value: Record<string, unknown> = {}
  for (const [name, prop] of Object.entries(tag.props as Record<string, unknown>)) {
    value[name] = prop instanceof Set
      ? [...prop].join(' ')
      : prop instanceof Map
        ? Object.fromEntries(prop)
        : prop
  }
  for (const key of TagConfigKeys) {
    if (tag[key as keyof HeadTag] !== undefined) {
      value[key] = tag[key as keyof HeadTag]
    }
  }
  return value
}
