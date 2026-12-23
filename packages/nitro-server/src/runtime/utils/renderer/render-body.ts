import { encodeDocument } from 'nuxt/internal/renderer/encode'

/** A rendered document: the bytes that are sent, and the HTML they were encoded from. */
export interface RenderBody {
  bytes: Uint8Array<ArrayBuffer>
  readonly html: string
}

/** Encode a rendered document once; `html` stays available for `render:response` listeners. */
export function toRenderBody (html: string | string[]): RenderBody {
  if (typeof html === 'string') {
    return {
      bytes: encodeDocument([html]),
      html,
    }
  }
  const chunks = html
  let joined: string | undefined
  return {
    bytes: encodeDocument(chunks),
    get html () { return joined ??= chunks.join('') },
  }
}
