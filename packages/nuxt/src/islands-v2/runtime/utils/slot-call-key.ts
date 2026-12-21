import { toRaw } from 'vue'

/**
 * Key of a slot call: a short hash of its slot props as JSON.
 * Server and client compute it alike, so the client finds the HTML rendered for the props it passes.
 * Example: `{ item: 'A' }` gives a short hash, and no props give `''`.
 */
export function slotCallKey (props: Record<string, unknown> | null | undefined): string {
  // `undefined` for props whose `toJSON` returns nothing.
  let json: string | undefined
  try {
    // Raw values are read, so a client render does not track the slot props through the key.
    json = JSON.stringify(props ?? {}, (_, value) => toRaw(value))
  } catch {
    // Props with a cycle or a bigint share the key of a call without props.
    return ''
  }
  return json === undefined || json === '{}' ? '' : hash(json)
}

// 53-bit hash (cyrb53), so each call adds a few bytes to the HTML instead of its props.
function hash (text: string): string {
  let h1 = 0xDEADBEEF
  let h2 = 0x41C6CE57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}
