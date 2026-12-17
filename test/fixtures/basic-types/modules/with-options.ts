import { defineNuxtModule } from 'nuxt/kit'

export default defineNuxtModule<{ foo?: string, baz: number }>().with({
  meta: {
    name: 'with-options-module',
    configKey: 'withOptionsModule',
  },
  defaults: {
    foo: 'bar',
  },
  setup () {},
})
