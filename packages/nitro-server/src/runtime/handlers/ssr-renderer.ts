import { fetchService } from 'nitro/services'
import type { H3Event } from 'nitro/h3'

import { keepRoutedEvent } from '../utils/routed-event'

export default function ssrRenderer (event: H3Event): Promise<Response> {
  keepRoutedEvent(event)
  return fetchService('ssr', event.req)
}
