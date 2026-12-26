import { defineComponent, h } from 'vue'
import type { DefineSetupFnComponent, SlotsType, VNode } from 'vue'
import type { AnnouncerPoliteness, NuxtAnnouncer, NuxtAnnouncerOpts } from '../composables/announcer'

export interface AnnouncerProps {
  atomic?: boolean
  politeness?: AnnouncerPoliteness
}

export type AnnouncerSlots = SlotsType<{
  default?: (props: { message: string }) => VNode[]
}>

const visuallyHidden = {
  'border': '0',
  'clip': 'rect(0 0 0 0)',
  'clip-path': 'inset(50%)',
  'height': '1px',
  'width': '1px',
  'overflow': 'hidden',
  'position': 'absolute',
  'white-space': 'nowrap',
  'word-wrap': 'normal',
  'margin': '-1px',
  'padding': '0',
}

/* @__NO_SIDE_EFFECTS__ */
export function defineAnnouncerComponent (name: string, className: string, atomic: boolean, useAnnouncer: (opts: NuxtAnnouncerOpts) => Omit<NuxtAnnouncer, '_cleanup'>): DefineSetupFnComponent<AnnouncerProps, {}, AnnouncerSlots> {
  return defineComponent({
    name,
    props: {
      atomic: {
        type: Boolean,
        default: atomic,
      },
      politeness: {
        type: String as () => AnnouncerPoliteness,
        default: 'polite',
      },
    },
    setup (props, { slots, expose }) {
      const { set, polite, assertive, message, politeMessage, assertiveMessage, politeness } = useAnnouncer({ politeness: props.politeness })

      expose({ set, polite, assertive, message, politeness })

      // Both regions are rendered up front and never change their role or
      // aria-live value afterwards. A polite message and an assertive message
      // therefore live in separate elements and cannot overwrite each other,
      // and neither region mutates its role mid-flight.
      function renderRegion (channel: 'polite' | 'assertive', text: string) {
        return h('span', {
          'role': channel === 'assertive' ? 'alert' : 'status',
          'aria-live': politeness.value === 'off' ? 'off' : channel,
          'aria-atomic': props.atomic,
          'style': visuallyHidden,
        }, slots.default ? slots.default({ message: text }) : text)
      }

      return () => h('span', {
        class: className,
        style: {
          position: 'absolute',
        },
      }, [
        renderRegion('polite', politeMessage.value),
        renderRegion('assertive', assertiveMessage.value),
      ])
    },
  }) as unknown as DefineSetupFnComponent<AnnouncerProps, {}, AnnouncerSlots>
}
