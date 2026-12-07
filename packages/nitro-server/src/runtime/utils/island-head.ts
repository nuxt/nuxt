import type { HeadEntryOptions, HeadTag, SerializableHead } from '@unhead/vue/types'
import { FlatMetaPlugin, SafeInputPlugin } from '@unhead/vue/plugins'
import { createHead } from '@unhead/vue/server'
import { TagConfigKeys, ValidHeadTags, VueResolver, resolveTags, walkResolver } from '@unhead/vue/utils'

const SINGLE_TAGS = new Set(['htmlAttrs', 'bodyAttrs', 'base'])

/**
 * Resolve head entries into a single serializable head input for an island response,
 * applying unhead's merging, deduplication and `useHeadSafe` rules.
 */
export function mergeIslandHead (entries: Iterable<{ input: unknown, options?: HeadEntryOptions }>): SerializableHead {
  const head = createHead({ disableDefaults: true, plugins: [SafeInputPlugin, FlatMetaPlugin] })
  const islandHead: Record<string, any> = {}
  for (const entry of entries) {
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
        islandHead.title = tag.textContent ?? null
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
        ? [...prop].map(([property, propertyValue]) => `${property}:${propertyValue}`).join(';')
        : prop
  }
  for (const key of TagConfigKeys) {
    if (tag[key as keyof HeadTag] !== undefined) {
      value[key] = tag[key as keyof HeadTag]
    }
  }
  return value
}
