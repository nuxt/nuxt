import type { NuxtIslandResponse, NuxtSSRContext } from '#app/types'
import { appRootTag } from 'nuxt/internal/renderer-config'

const ROOT_NODE_REGEX = new RegExp(`^<${appRootTag}[^>]*>([\\s\\S]*)<\\/${appRootTag}>$`)

/**
 * remove the root node from the html body
 */
export function getServerComponentHTML (body: string): string {
  const match = body.match(ROOT_NODE_REGEX)
  return match?.[1] || body
}

// The slot and client component responses below are read by the server builders, which also
// serve Nuxt 4 builds with `<Teleport>` islands.
const SSR_ISLAND_TELEPORT_MARKER = /^uid=([^;]*);(slot|client)=(.*)$/
const SSR_CLIENT_SLOT_MARKER = /^island-slot=([^;]*);(.*)$/

export function getSlotIslandResponse (ssrContext: NuxtSSRContext): NuxtIslandResponse['slots'] {
  if (!ssrContext.islandContext || !Object.keys(ssrContext.islandContext.slots).length) { return undefined }
  const response: NuxtIslandResponse['slots'] = {}
  for (const [name, slot] of Object.entries(ssrContext.islandContext.slots)) {
    response[name] = {
      ...slot,
      fallback: ssrContext.teleports?.[`island-fallback=${name}`],
    }
  }
  return response
}

export function getClientIslandResponse (ssrContext: NuxtSSRContext): NuxtIslandResponse['components'] {
  if (!ssrContext.islandContext || !Object.keys(ssrContext.islandContext.components).length) { return undefined }
  const teleports = ssrContext.teleports ?? {}

  const clientTeleports = new Map<string, string>()
  const slotTeleports = new Map<string, Record<string, string>>()
  for (const key in teleports) {
    const [, , kind, componentUid] = key.match(SSR_ISLAND_TELEPORT_MARKER) ?? []
    if (kind === 'client') {
      if (!clientTeleports.has(componentUid!)) { clientTeleports.set(componentUid!, teleports[key]!) }
      continue
    }
    const [, id, slot] = key.match(SSR_CLIENT_SLOT_MARKER) ?? []
    if (!slot) { continue }
    const slots = slotTeleports.get(id!) ?? {}
    slots[slot] = teleports[key]!
    slotTeleports.set(id!, slots)
  }

  const response: NuxtIslandResponse['components'] = {}
  for (const [clientUid, component] of Object.entries(ssrContext.islandContext.components)) {
    response[clientUid] = {
      ...component,
      // when there's no teleport for the component UID, use the one keyed by island and component UID
      html: withoutTeleportAnchor(teleports[clientUid]) || withoutTeleportAnchor(clientTeleports.get(clientUid)),
      slots: slotTeleports.get(clientUid) ?? {},
    }
  }
  return response
}

/** Remove the teleport anchor to avoid hydration issues. */
function withoutTeleportAnchor (html: string | undefined): string {
  return html?.replaceAll('<!--teleport start anchor-->', '') || ''
}
